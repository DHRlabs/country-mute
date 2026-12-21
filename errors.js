const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SESSION_CODES = new Set([32, 64, 89, 215, 261, 326]);
const LOCKED_CODES = new Set([64, 261, 326]);
const TARGET_CODES = new Set([34, 50, 63]);
const RATE_WAIT = 15 * MINUTE;
const STRIKE_LIMIT = 3;
const STRIKE_ROWS = 500;
const BACKOFF = {
  transient: [MINUTE, 30 * MINUTE],
  session: [15 * MINUTE, 6 * HOUR],
  discovery: [5 * MINUTE, 6 * HOUR]
};

function clock(time) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(time);
}

// Every X call names one account, so an unknown failure counts against that account.
function classify(result) {
  const codes = result.errorCodes ?? [];
  const status = result.status ?? 0;
  if (result.networkError) return "transient";
  if (status === 429 || codes.includes(88)) return "rate";
  if (codes.some(code => SESSION_CODES.has(code))) return "session";
  if (codes.some(code => TARGET_CODES.has(code))) return "target";
  if (status === 401) return "session";
  if (status === 403 || status === 404) return "target";
  if (status >= 500) return "transient";
  return "target";
}

function setStatus(engine, until, text, now) {
  if (!(engine.status?.until > now) || until >= engine.status.until) engine.status = { until, text };
}

function holdUntil(engine, slot, reason, until) {
  if (!(engine[slot]?.until >= until)) engine[slot] = { until, step: 0, reason };
}

function holdBackoff(engine, slot, reason, now) {
  const held = engine[slot];
  if (held?.until > now) return held.until;
  const step = held?.reason === reason ? held.step + 1 : 0;
  const [base, cap] = BACKOFF[reason];
  const until = now + Math.min(base * 2 ** step, cap);
  engine[slot] = { until, step, reason };
  return until;
}

function strike(engine, handle, now) {
  const row = engine.strikes[handle] ?? { times: [], until: 0 };
  row.times = [...row.times.filter(time => time > now - DAY), now];
  if (row.times.length >= STRIKE_LIMIT) {
    row.times = [];
    row.until = now + DAY;
  }
  engine.strikes[handle] = row;
}

function skipped(engine, handle, now) {
  return engine.strikes[handle]?.until > now;
}

function pruneStrikes(engine, now) {
  const rows = Object.entries(engine.strikes)
    .filter(([, row]) => row.until > now || row.times.some(time => time > now - DAY));
  engine.strikes = Object.fromEntries(rows.slice(-STRIKE_ROWS));
}

function failDiscovery(engine, status, now) {
  const until = holdBackoff(engine, "lookup", "discovery", now);
  const reason = status
    ? "X rejected the account query (HTTP " + status + "). X may require a header from its own web client."
    : "Country Mute could not find X's account query.";
  setStatus(engine, until, reason + " Retrying at " + clock(until) + ".", now);
}

// Applies the error contract to one X result and returns its class.
function settle(engine, operation, handle, result, now) {
  const queue = operation === "about" ? "lookup" : "mute";
  if (result.sessionChanged) return "skip";
  if (result.waiting) {
    if (result.waitingForX || result.bridgeUnavailable) {
      const text = result.bridgeUnavailable ? "Waiting for the connection to the X tab."
        : "Waiting for X's signed-in web requests.";
      setStatus(engine, now + MINUTE, text, now);
    }
    return "wait";
  }
  const kind = result.queryUnavailable ? "discovery" : result.ok ? "ok" : classify(result);
  if (kind === "rate" || result.limited) {
    holdUntil(engine, queue, "rate", result.resetAt > now ? result.resetAt : now + RATE_WAIT);
    const until = engine[queue].until;
    setStatus(engine, until, "Paused: X asked us to slow down, resumes " + clock(until), now);
  }
  if (kind === "ok") {
    if (!result.limited) engine[queue] = null;
    if (queue === "mute") engine.session = null;
  } else if (kind === "transient") {
    const until = holdBackoff(engine, queue, "transient", now);
    setStatus(engine, until, "X did not answer. Retrying at " + clock(until) + ".", now);
  } else if (kind === "session") {
    const until = holdBackoff(engine, "session", "session", now);
    if (queue === "lookup") holdUntil(engine, "lookup", "session", until);
    const locked = (result.errorCodes ?? []).some(code => LOCKED_CODES.has(code));
    const text = locked ? "X locked or restricted this account." : "X rejected this session.";
    setStatus(engine, until, text + " Paused until " + clock(until) + ".", now);
  } else if (kind === "discovery") {
    failDiscovery(engine, 0, now);
  } else if (kind === "target" && handle) {
    strike(engine, handle, now);
  }
  return kind;
}
