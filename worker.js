importScripts("places.js", "shared.js", "errors.js");

const ENGINE_VERSION = 4;
const WRITE_INTERVAL = 30_000;
const DISPATCH_WINDOW = 5_000;
const WRITES_PER_HOUR = 60;
const CHECKS_PER_HOUR = 60;
const LOOKUP_INTERVAL = 400;
const HEARTBEAT_INTERVAL = 10_000;
const TAB_WAIT_AGE = 30_000;
const ORIGIN = "https://x.com";
const OPERATIONS = {
  about: { queue: "lookup", scope: "account", about: true },
  following: { queue: "lookup", retryQueue: "following", scope: "non-account", about: false },
  relationship: { queue: "lookup", scope: "account", about: false },
  mute: { queue: "write", scope: "account", about: false },
  unmute: { queue: "write", scope: "account", about: false }
};
const EMPTY_ENGINE = {
  version: ENGINE_VERSION,
  viewerId: null,
  waiting: 0,
  waitingUntil: 0,
  lastPulseAt: 0,
  prunedAt: 0,
  nextLookupAt: 0,
  lastWriteAt: 0,
  writeTimes: [],
  checkTimes: [],
  lastLookupKind: null,
  holds: { lookup: null, lookupRate: null, following: null, write: null },
  sessions: {},
  strikes: {},
  checked: {},
  unavailableHandles: {},
  rejects: {},
  rejectedQueries: {}
};
let busy = false;

function readEngine(stored, now) {
  if (stored?.version === ENGINE_VERSION && stored.holds?.lookupRate !== undefined && stored.unavailableHandles) return stored;
  const engine = structuredClone(EMPTY_ENGINE);
  if (stored?.version !== 3 && stored?.version !== ENGINE_VERSION) return engine;
  Object.assign(engine, stored, {
    version: ENGINE_VERSION,
    holds: { ...engine.holds, ...stored.holds },
    unavailableHandles: { ...stored.unavailableHandles }
  });
  if (Array.isArray(stored.rejectedQueries)) {
    engine.rejectedQueries = Object.fromEntries(stored.rejectedQueries.map(id => [id, now + DAY]));
  }
  for (const queue of ["lookup", "following"]) {
    const hold = engine.holds[queue];
    if (hold?.kind !== "rate") continue;
    if (!(engine.holds.lookupRate?.until >= hold.until)) engine.holds.lookupRate = hold;
    engine.holds[queue] = null;
  }
  return engine;
}

function saveEngine(engine) {
  return chrome.storage.local.set({ engine });
}

// Drop country and following-list entries that nothing reads, once a day.
async function pruneStorage(engine, now) {
  if (engine.prunedAt + DAY > now) return false;
  engine.prunedAt = now;
  const stale = Object.entries(await chrome.storage.local.get(null)).filter(([key, row]) =>
    key.startsWith(COUNTRY_KEY) ? !(row?.fetchedAt > now - CACHE_AGE) :
      key.startsWith(FOLLOWING_DRAFT_KEY) && !freshFollowing(row, FOLLOWING_AGE, now)).map(([key]) => key);
  if (stale.length) await chrome.storage.local.remove(stale);
  return true;
}

async function xOperation(tab, engine, viewerId, operation, data, validate) {
  const meta = OPERATIONS[operation];
  let result;
  try {
    result = await chrome.tabs.sendMessage(tab.id, { kind: "x-operation", operation, viewerId, ...data },
      { documentId: tab.documentId });
  } catch {
    result = null;
  }
  result ??= { networkError: true };
  if (result.ok && validate) result.invalid = validate(result.data);
  result.kind = settle(engine, { ...meta, viewerId, id: data.targetId }, result, Date.now());
  return result;
}

// Reserve the latest possible send before dispatch. Keep it if the reply is lost.
async function timedX(tab, engine, viewerId, operation, data) {
  const reservedAt = Date.now();
  const deadline = reservedAt + DISPATCH_WINDOW;
  const writing = OPERATIONS[operation].queue === "write";
  const times = writing ? engine.writeTimes : engine.checkTimes;
  const slot = times.push(deadline) - 1;
  const lastWriteAt = engine.lastWriteAt;
  if (writing) engine.lastWriteAt = deadline;
  else {
    engine.nextLookupAt = deadline + LOOKUP_INTERVAL;
    engine.lastLookupKind = "check";
  }
  await saveEngine(engine);
  const result = await xOperation(tab, engine, viewerId, operation, { ...data, deadline },
    payload => payload?.id === data.targetId ? null : "target");
  if (Number.isFinite(result.sentAt) && result.sentAt >= reservedAt && result.sentAt <= deadline) {
    times[slot] = result.sentAt;
    if (writing) engine.lastWriteAt = result.sentAt;
    else engine.nextLookupAt = result.sentAt + LOOKUP_INTERVAL;
  } else if (writing && result.skip && result.sentAt === undefined) {
    times.pop();
    engine.lastWriteAt = lastWriteAt;
  }
  return result;
}

async function syncFollowing(tab, engine, viewerId, now) {
  const draftKey = FOLLOWING_DRAFT_KEY + viewerId;
  const stored = (await chrome.storage.local.get(draftKey))[draftKey];
  const draft = Array.isArray(stored?.ids) && typeof stored.cursor === "string" && freshFollowing(stored, FOLLOWING_AGE, now)
    ? stored : { cursor: "-1", ids: [], seen: [], startedAt: now };
  engine.nextLookupAt = now + LOOKUP_INTERVAL;
  engine.lastLookupKind = "following";
  await saveEngine(engine);
  const result = await xOperation(tab, engine, viewerId, "following", { cursor: draft.cursor }, data =>
    !data || data.nextCursor === draft.cursor || draft.seen.includes(data.nextCursor) ? "transient" : null);
  if (result.invalid) await chrome.storage.local.remove(draftKey);
  if (result.kind !== "ok" || result.viewerChanged) return;
  const { ids, nextCursor } = result.data;
  const merged = [...new Set([...draft.ids, ...ids])];
  if (nextCursor === "0") {
    if (freshFollowing(draft)) {
      await chrome.storage.local.set({ [FOLLOWING_KEY + viewerId]: { ids: merged, startedAt: draft.startedAt } });
    }
    await chrome.storage.local.remove(draftKey);
    return;
  }
  await chrome.storage.local.set({
    [draftKey]: { cursor: nextCursor, ids: merged, seen: [...draft.seen, draft.cursor], startedAt: draft.startedAt }
  });
}

function unavailableHandle(engine, viewerId, handle, now) {
  return engine.unavailableHandles[viewerTargetKey(viewerId, "@" + handle.toLowerCase())] > now;
}

async function lookup(tab, engine, viewerId, item) {
  engine.nextLookupAt = Date.now() + LOOKUP_INTERVAL;
  engine.lastLookupKind = "about";
  await saveEngine(engine);
  const expectedHandle = item.handle.toLowerCase();
  const result = await xOperation(tab, engine, viewerId, "about", {
    targetId: item.id, handle: item.handle, rejected: Object.keys(engine.rejectedQueries)
  }, data => {
    if (data?.unavailable) return null;
    if (item.id) return data?.id === item.id ? null : "target";
    return USER_ID.test(data?.id ?? "") && data?.handle === expectedHandle ? null : "target";
  });
  if (result.viewerChanged) return result;
  if (!item.id && result.kind === "target") {
    engine.unavailableHandles[viewerTargetKey(viewerId, "@" + expectedHandle)] = Date.now() + HOUR;
    return result;
  }
  if (result.kind !== "ok") return result;
  const { id, country, unavailable } = result.data;
  const fetchedAt = Date.now();
  if (unavailable) {
    if (item.id) await chrome.storage.local.set({ [COUNTRY_KEY + item.id]: { country: "", fetchedAt } });
    else engine.unavailableHandles[viewerTargetKey(viewerId, "@" + expectedHandle)] = fetchedAt + HOUR;
    return result;
  }
  if (USER_ID.test(id ?? "")) {
    await chrome.storage.local.set({ [COUNTRY_KEY + id]: { country, fetchedAt } });
  }
  return result;
}

function memoSkipped(engine, viewerId, id, now) {
  return engine.checked[viewerTargetKey(viewerId, id)] > now;
}

async function addMute(tab, engine, viewerId, state, ledger, candidates, now) {
  if (engine.checkTimes.length >= CHECKS_PER_HOUR) return false;
  const item = candidates.find(({ id, handle }) => id !== viewerId && !skipped(engine, viewerId, id, now) &&
    !memoSkipped(engine, viewerId, id, now) && muteConsent(state, id, handle, now) &&
    !ledger.entries.some(mute => mute.id === id));
  if (!item) return false;
  const consent = muteConsent(state, item.id, item.handle, now);
  const check = await timedX(tab, engine, viewerId, "relationship", { targetId: item.id });
  if (check.kind !== "ok" || check.viewerChanged) return true;
  const relation = check.data;
  if (relation.following !== false || relation.muting !== false) {
    if (relation.following === true || relation.muting === true) {
      engine.checked[viewerTargetKey(viewerId, item.id)] = Date.now() + DAY;
    }
    return true;
  }
  const fresh = await chrome.storage.local.get({ ...DEFAULT_SETTINGS, [COUNTRY_KEY + item.id]: null });
  const freshNow = Date.now();
  if (muteConsent(fresh, item.id, item.handle, freshNow) !== consent || sessionStopped(engine, viewerId, freshNow)) return true;
  const result = await timedX(tab, engine, viewerId, "mute", { targetId: item.id, handle: item.handle, consent });
  if (result.kind === "target" && !result.invalid) engine.muteRejectedBy = viewerId;
  else if (result.kind !== "skip" && engine.muteRejectedBy === viewerId) delete engine.muteRejectedBy;
  if (result.kind === "ok") {
    ledger.entries = [...ledger.entries, item];
    ledger.undo = null;
  }
  return true;
}

async function undoMute(tab, engine, viewerId, ledger, now) {
  const entry = ledger.entries.find(row => !skipped(engine, viewerId, row.id, now));
  if (entry) {
    const result = await timedX(tab, engine, viewerId, "unmute", { targetId: entry.id });
    if (result.kind === "ok") ledger.entries = ledger.entries.filter(row => row !== entry);
  }
  if (!ledger.entries.some(row => !skipped(engine, viewerId, row.id, Date.now()))) ledger.undo = { active: false };
}

async function advance(tab, engine, viewerId, state, ledger, followingFresh, { unresolved, candidates }, now) {
  const stopped = sessionStopped(engine, viewerId, now);
  const canWrite = !stopped && !(engine.holds.write?.until > now) && engine.lastWriteAt + WRITE_INTERVAL <= now &&
    engine.writeTimes.length < WRITES_PER_HOUR;
  const lookupReady = !stopped && engine.nextLookupAt <= now && !(engine.holds.lookupRate?.until > now);
  const canLookup = lookupReady && !(engine.holds.lookup?.until > now);
  const canFollow = lookupReady && !(engine.holds.following?.until > now);
  if (canWrite && ledger.undo?.active) {
    await undoMute(tab, engine, viewerId, ledger, now);
    return { action: "undo" };
  }
  if (!state.enabled) return null;
  const followTurn = engine.lastLookupKind !== "following" || !unresolved.length;
  if (canFollow && followTurn && state.picks.length > 0 && !followingFresh) {
    await syncFollowing(tab, engine, viewerId, now);
    return { action: "following" };
  }
  const preferLookup = engine.lastLookupKind === "check" && unresolved.length > 0;
  if (!preferLookup && canWrite && canLookup && state.muteOnX && !ledger.undo?.active &&
      await addMute(tab, engine, viewerId, state, ledger, candidates, now)) return { action: "mute" };
  if (!canLookup) return null;
  const pendingIds = new Set(Object.values(engine.rejects).map(row => row.id));
  const item = unresolved.find(row => !row.id || !pendingIds.has(row.id)) ?? unresolved[0];
  if (item) {
    const result = await lookup(tab, engine, viewerId, item);
    return { action: "about", item, result };
  }
  return null;
}

async function pulse(tab, message) {
  const { viewerId, ready, unresolved, candidates } = message;
  const ledgerKey = MUTES_KEY + viewerId;
  const followingKey = FOLLOWING_KEY + viewerId;
  const items = [...unresolved, ...candidates];
  const defaults = { ...DEFAULT_SETTINGS, engine: null, [ledgerKey]: null, [followingKey]: null };
  for (const { id } of items) if (id) defaults[COUNTRY_KEY + id] = null;
  const state = await chrome.storage.local.get(defaults);
  const now = Date.now();
  const engine = readEngine(state.engine, now);
  const ledger = readLedger(state[ledgerKey]);
  const { entries, undo } = ledger;
  let dirty = pruneEngine(engine, now) || engine !== state.engine;
  if (await pruneStorage(engine, now)) dirty = true;
  if (engine.viewerId !== viewerId) {
    engine.viewerId = viewerId;
    dirty = true;
  }
  if (ready && ledger.undo?.active && engine.lastPulseAt + HEARTBEAT_INTERVAL <= now) {
    engine.lastPulseAt = now;
    dirty = true;
  }
  const missing = state.enabled ? unresolved.filter(({ id, handle }) =>
    id ? !freshCountry(state[COUNTRY_KEY + id], now) && !skipped(engine, viewerId, id, now)
      : !unavailableHandle(engine, viewerId, handle, now)
  ) : [];
  if (engine.waiting !== missing.length || (missing.length > 0 && engine.waitingUntil - now < TAB_WAIT_AGE / 2)) {
    engine.waiting = missing.length;
    engine.waitingUntil = missing.length ? now + TAB_WAIT_AGE : 0;
    dirty = true;
  }
  const following = state[followingKey];
  const followingFresh = Array.isArray(following?.ids) && freshFollowing(following, FOLLOWING_REFRESH, now);
  let outcome = null;
  let chain = false;
  let held = false;
  let stopped = false;
  try {
    if (ready) {
      outcome = await advance(tab, engine, viewerId, state, ledger, followingFresh, { unresolved: missing, candidates }, now);
      if (outcome) dirty = true;
      const afterNow = Date.now();
      stopped = sessionStopped(engine, viewerId, afterNow);
      held = stopped || engine.holds.lookup?.until > afterNow || engine.holds.lookupRate?.until > afterNow;
      if (outcome?.action === "about") {
        const resolved = outcome.result?.kind === "ok" ||
          (outcome.item.id ? skipped(engine, viewerId, outcome.item.id, afterNow)
            : unavailableHandle(engine, viewerId, outcome.item.handle, afterNow));
        const remaining = resolved ? Math.max(0, missing.length - 1) : missing.length;
        engine.waiting = remaining;
        engine.waitingUntil = remaining ? afterNow + TAB_WAIT_AGE : 0;
        chain = !held && (outcome.result?.kind === "ok" ? remaining > 0 : missing.length > 1);
      }
    }
  } finally {
    if (entries !== ledger.entries || undo !== ledger.undo) {
      await chrome.storage.local.set({ engine, [ledgerKey]: ledger });
    } else if (dirty) await saveEngine(engine);
  }
  return { ok: true, chain, held, stopped, waiting: engine.waiting };
}

async function startUndo(viewerId) {
  if (typeof viewerId !== "string" || !USER_ID.test(viewerId)) return { count: 0 };
  const key = MUTES_KEY + viewerId;
  const { engine: storedEngine, [key]: stored } = await chrome.storage.local.get({ engine: null, [key]: null });
  const now = Date.now();
  const engine = readEngine(storedEngine, now);
  if (engine.viewerId !== viewerId) return { ok: false };
  const ledger = readLedger(stored);
  if (!ledger.entries.length) {
    await chrome.storage.local.set({ muteOnX: false });
    return { count: 0 };
  }
  if (!ledger.undo?.active) {
    engine.lastPulseAt = now;
    await chrome.storage.local.set({ engine, [key]: { entries: ledger.entries, undo: { active: true } }, muteOnX: false });
  }
  return { count: ledger.entries.length };
}

function validItems(items, allowNullId = false) {
  return Array.isArray(items) && items.every(item =>
    (item?.id === null ? allowNullId : typeof item?.id === "string" && USER_ID.test(item.id)) &&
    typeof item?.handle === "string" && HANDLE.test(item.handle));
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const isPulse = sender.tab && sender.frameId === 0 && sender.origin === ORIGIN && message.kind === "pulse" &&
    typeof message.viewerId === "string" && USER_ID.test(message.viewerId) && typeof message.ready === "boolean" &&
    validItems(message.unresolved, true) && validItems(message.candidates, false);
  const isUndo = message.kind === "undo" && sender.url === chrome.runtime.getURL("popup.html");
  if (!isPulse && !isUndo) return false;
  if (busy) {
    reply({ busy: true });
    return false;
  }
  busy = true;
  const task = isPulse ? pulse({ id: sender.tab.id, documentId: sender.documentId }, message) : startUndo(message.viewerId);
  task.then(result => reply(result ?? { ok: true }), () => reply({ ok: false })).finally(() => {
    busy = false;
  });
  return true;
});
