const SESSION_CODES = new Set([32, 64, 89, 215, 261, 326]);
const TARGET_CODES = new Set([34, 50, 63]);
const RATE_WAIT = 15 * MINUTE;
const STRIKE_LIMIT = 3;
const BACKOFF = {
  transient: [MINUTE, 30 * MINUTE],
  session: [15 * MINUTE, 6 * HOUR],
  discovery: [5 * MINUTE, 6 * HOUR]
};

// One classifier for every X call and every X script fetch.
function classify(result, scope) {
  const codes = result.errorCodes ?? [];
  const status = result.status ?? 0;
  if (result.networkError) return "transient";
  if (status === 429 || codes.includes(88)) return "rate";
  if (status >= 500) return "transient";
  if (codes.some(code => SESSION_CODES.has(code))) return "session";
  if (codes.some(code => TARGET_CODES.has(code))) return scope === "account" ? "target" : "transient";
  if (status === 401 && !result.script) return "session";
  return scope === "account" ? "target" : "transient";
}

function backoff(held, kind, now) {
  const step = held?.kind === kind ? held.step + 1 : 0;
  const [base, cap] = BACKOFF[kind];
  return { kind, step, until: now + Math.min(base * 2 ** step, cap) };
}

function sessionStopped(engine, viewerId, now) {
  return engine.sessions[viewerId]?.until > now;
}

function strike(engine, viewerId, id, at, now = at) {
  const key = viewerTargetKey(viewerId, id);
  const row = engine.strikes[key] ?? { times: [] };
  row.times = [...row.times, at].filter(time => time > now - 2 * DAY);
  engine.strikes[key] = row;
}

function skipped(engine, viewerId, id, now) {
  const row = engine.strikes[viewerTargetKey(viewerId, id)];
  const times = [...(row?.times ?? [])];
  for (const pending of Object.values(engine.rejects)) {
    if (pending.id === id) times.push(...(pending.times[viewerId] ?? []));
  }
  times.sort((a, b) => a - b);
  // A live skip can depend on strikes from the day before it started.
  return times.some((time, index) => time > now - DAY && times[index - STRIKE_LIMIT + 1] > time - DAY);
}

function pruneEngine(engine, now) {
  let changed = false;
  for (const [key, row] of Object.entries(engine.strikes)) {
    const times = row.times.filter(time => time > now - 2 * DAY);
    if (!times.length) {
      delete engine.strikes[key];
      changed = true;
    } else if (times.length !== row.times.length) {
      row.times = times;
      changed = true;
    }
  }
  for (const [key, until] of Object.entries(engine.checked)) {
    if (!(until > now)) {
      delete engine.checked[key];
      changed = true;
    }
  }
  for (const [key, until] of Object.entries(engine.unavailableHandles ?? {})) {
    if (!(until > now)) {
      delete engine.unavailableHandles[key];
      changed = true;
    }
  }
  for (const [queryId, until] of Object.entries(engine.rejectedQueries)) {
    if (!(until > now)) {
      delete engine.rejectedQueries[queryId];
      changed = true;
    }
  }
  for (const pending of Object.values(engine.rejects)) {
    for (const [viewerId, attempts] of Object.entries(pending.times)) {
      const times = attempts.filter(time => time > now - 2 * DAY);
      if (times.length === attempts.length) continue;
      if (times.length) pending.times[viewerId] = times;
      else delete pending.times[viewerId];
      changed = true;
    }
  }
  const writeTimes = engine.writeTimes.filter(time => time > now - HOUR);
  if (writeTimes.length !== engine.writeTimes.length) {
    engine.writeTimes = writeTimes;
    changed = true;
  }
  const checkTimes = engine.checkTimes.filter(time => time > now - HOUR);
  if (checkTimes.length !== engine.checkTimes.length) {
    engine.checkTimes = checkTimes;
    changed = true;
  }
  return changed;
}

function settle(engine, subject, result, now) {
  if (result.skip) return "skip";
  const kind = settleResult(engine, subject, result, now);
  if (kind === "rate" || (!result.networkError && result.rateExhausted && result.resetAt > now)) {
    const rateQueue = subject.queue === "lookup" ? "lookupRate" : subject.queue;
    const until = (result.script && result.rateExhausted) || result.resetAt > now ? result.resetAt : now + RATE_WAIT;
    if (!(engine.holds[rateQueue]?.until >= until)) engine.holds[rateQueue] = { kind: "rate", step: 0, until };
  }
  return kind;
}

function settleResult(engine, subject, result, now) {
  const { queue, retryQueue = queue } = subject;
  const scope = result.script ? "non-account" : subject.scope;
  const codes = result.errorCodes ?? [];
  const kind = result.invalid ?? (result.ok ? "ok" : result.queryUnavailable ? "discovery" :
    result.script && result.rateExhausted ? "rate" : classify(result, scope));
  const held = engine.holds[retryQueue];
  if (subject.about && kind === "ok" && result.queryId && engine.rejects[result.queryId]) {
    const pending = engine.rejects[result.queryId];
    for (const [viewerId, times] of Object.entries(pending.times)) {
      for (const at of times) strike(engine, viewerId, pending.id, at, now);
    }
    delete engine.rejects[result.queryId];
  }
  if (kind === "ok") {
    if (held?.kind !== "discovery" || subject.about) engine.holds[retryQueue] = null;
    if (queue === "write") delete engine.sessions[subject.viewerId];
    return "ok";
  }
  if (kind === "rate") return "rate";
  if (kind === "session") {
    engine.sessions[subject.viewerId] = backoff(engine.sessions[subject.viewerId], kind, now);
    return "session";
  }
  if (kind === "target") {
    if (!USER_ID.test(subject.id ?? "")) return "target";
    const explicit = codes.some(code => TARGET_CODES.has(code));
    if (subject.about && result.queryId && !explicit && (result.status === 400 || result.status === 404)) {
      const pending = engine.rejects[result.queryId] ??= { id: subject.id, times: {} };
      if (pending.id !== subject.id) {
        delete engine.rejects[result.queryId];
        engine.rejectedQueries[result.queryId] = now + DAY;
        engine.holds[retryQueue] = backoff(held, "discovery", now);
        return "discovery";
      }
      (pending.times[subject.viewerId] ??= []).push(now);
      return "pending";
    }
    strike(engine, subject.viewerId, subject.id, now);
    return "target";
  }
  engine.holds[retryQueue] = backoff(held, kind, now);
  return kind;
}
