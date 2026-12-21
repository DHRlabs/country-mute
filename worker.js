importScripts("places.js", "shared.js", "errors.js");

const MUTE_INTERVAL = 30_000;
const MUTES_PER_HOUR = 60;
const LOOKUP_INTERVAL = 20_000;
const WORK_AGE = 3 * MINUTE;
const WAIT_RETRY = 10_000;
const WAIT_LIMIT = 3;
const HEARTBEAT_INTERVAL = 10_000;
const HOSTS = new Set(["https://x.com", "https://twitter.com"]);
const EMPTY_ENGINE = {
  viewerId: null,
  waiting: 0,
  lastPulseAt: 0,
  nextLookupAt: 0,
  nextMutationAt: 0,
  mutationTimes: [],
  lookup: null,
  mute: null,
  session: null,
  status: null,
  strikes: {}
};
const work = new Map();
const waits = new Map();
let rejects = { id: null, handles: new Set() };
let staleQuery;
let workViewer;
let busy = false;

function engineFrom(stored) {
  return Object.fromEntries(Object.entries(EMPTY_ENGINE).map(([key, value]) => [key, stored[key] ?? structuredClone(value)]));
}

function saveEngine(engine) {
  return chrome.storage.local.set({ engine });
}

async function xOperation(tabId, engine, operation, handle, data = {}) {
  let result;
  try {
    result = await chrome.tabs.sendMessage(tabId, { kind: "x-operation", operation, viewerId: engine.viewerId, handle, ...data });
  } catch {
    result = null;
  }
  result ??= { waiting: true, bridgeUnavailable: true };
  result.kind = settle(engine, operation, handle, result, Date.now());
  return result;
}

// Two different accounts rejected by one query id means the id is stale.
function trackQuery(engine, handle, result) {
  const rejected = result.queryId && (result.status === 400 || result.status === 404);
  if (!rejected) {
    if (result.kind === "ok") {
      rejects = { id: null, handles: new Set() };
      staleQuery = undefined;
    }
    return;
  }
  if (rejects.id !== result.queryId) rejects = { id: result.queryId, handles: new Set() };
  rejects.handles.add(handle);
  if (rejects.handles.size < 2) return;
  staleQuery = result.queryId;
  rejects = { id: null, handles: new Set() };
  failDiscovery(engine, result.status, Date.now());
}

async function lookup(tabId, engine, item) {
  const startedAt = Date.now();
  engine.nextLookupAt = startedAt + LOOKUP_INTERVAL;
  await saveEngine(engine);
  const result = await xOperation(tabId, engine, "about", item.handle, { staleId: staleQuery });
  trackQuery(engine, item.handle, result);
  if (result.kind !== "ok") return;
  work.delete(item.handle);
  const { userId, country, unavailable } = result.data;
  const key = COUNTRY_KEY + item.handle;
  if (unavailable) {
    await chrome.storage.local.set({ [key]: { country: "", userId: "", fetchedAt: Date.now() } });
  } else if (USER_ID.test(userId ?? "")) {
    await chrome.storage.local.set({ [key]: { country, userId, fetchedAt: Date.now() } });
  } else {
    strike(engine, item.handle, Date.now());
  }
}

async function writeMute(tabId, engine, operation, targetId, handle) {
  const now = Date.now();
  engine.mutationTimes.push(now);
  engine.nextMutationAt = now + MUTE_INTERVAL;
  await saveEngine(engine);
  const result = await xOperation(tabId, engine, operation, handle, { targetId });
  if (result.kind === "wait" || result.kind === "skip") {
    engine.mutationTimes.pop();
    engine.nextMutationAt = Date.now() + WAIT_RETRY;
  }
  return result;
}

async function addMute(tabId, engine, state, ledgerKey, ledger, candidates, now) {
  const handle = candidates.find(handle => {
    const entry = state[COUNTRY_KEY + handle];
    return freshCountry(entry, now) && entry.userId && entry.userId !== engine.viewerId && !skipped(engine, handle, now) &&
      !isExempt(state, handle) && matchesPlace(entry.country, state.picks) &&
      !ledger.entries.some(mute => mute.id === entry.userId);
  });
  if (!handle) return false;
  const key = COUNTRY_KEY + handle;
  const entry = state[key];
  const result = await writeMute(tabId, engine, "mute", entry.userId, handle);
  if (result.kind === "wait") {
    const count = (waits.get(handle) ?? 0) + 1;
    waits.set(handle, count);
    if (count >= WAIT_LIMIT && !result.waitingForX && !result.bridgeUnavailable) {
      waits.delete(handle);
      strike(engine, handle, Date.now());
      setStatus(engine, Date.now() + WORK_AGE, "Waiting for X to finish a follow or mute.", Date.now());
    }
    return true;
  }
  waits.delete(handle);
  if (result.kind !== "ok") return true;
  if (result.data?.targetId === entry.userId) {
    await chrome.storage.local.set({ [ledgerKey]: { entries: [...ledger.entries, { id: entry.userId, handle }], undo: null } });
  } else {
    strike(engine, handle, Date.now());
    await chrome.storage.local.remove(key);
  }
  return true;
}

async function undoMute(tabId, engine, ledgerKey, ledger) {
  const entry = ledger.entries.find(row => !row.stuck);
  if (entry) {
    const result = await writeMute(tabId, engine, "unmute", entry.id);
    if (result.kind !== "ok" && result.kind !== "target") return;
    ledger.entries = ledger.entries.filter(row => row !== entry);
    if (result.kind === "target" || result.data?.targetId !== entry.id) {
      const undoFailures = (entry.undoFailures ?? 0) + 1;
      ledger.entries.push({ ...entry, undoFailures, stuck: undoFailures >= MAX_ATTEMPTS });
    }
  }
  if (ledger.entries.every(row => row.stuck)) ledger.undo = { active: false };
  await chrome.storage.local.set({ [ledgerKey]: ledger });
}

function queueWork(handles, now, tabId) {
  return handles.map(handle => {
    const item = work.get(handle) ?? { handle };
    item.seenAt = now;
    item.tabId = tabId;
    work.set(handle, item);
    return item;
  });
}

async function advance(tabId, engine, state, ledgerKey, ledger, candidates, requested, now) {
  const writesHeld = engine.session?.until > now || engine.mute?.until > now;
  engine.mutationTimes = engine.mutationTimes.filter(time => time > now - HOUR);
  const canMutate = !writesHeld && engine.nextMutationAt <= now && engine.mutationTimes.length < MUTES_PER_HOUR;
  if (canMutate && ledger.undo?.active) {
    await undoMute(tabId, engine, ledgerKey, ledger);
    return;
  }
  if (!state.enabled) return;
  if (canMutate && state.muteOnX && !ledger.undo?.active &&
      await addMute(tabId, engine, state, ledgerKey, ledger, candidates, now)) return;
  if (engine.nextLookupAt > now || engine.lookup?.until > now) return;
  const item = requested.findLast(row => !skipped(engine, row.handle, now));
  if (item) await lookup(tabId, engine, item);
}

async function pulse(tabId, { viewerId, unresolved, candidates }) {
  const ledgerKey = MUTES_KEY + viewerId;
  const handles = [...new Set([...unresolved, ...candidates])];
  const defaults = { ...DEFAULT_SETTINGS, engine: EMPTY_ENGINE, [ledgerKey]: null };
  for (const handle of handles) defaults[COUNTRY_KEY + handle] = null;
  const state = await chrome.storage.local.get(defaults);
  const engine = engineFrom(state.engine);
  const ledger = readLedger(state[ledgerKey]);
  const now = Date.now();
  if (workViewer !== viewerId) {
    work.clear();
    waits.clear();
    rejects = { id: null, handles: new Set() };
    staleQuery = undefined;
    workViewer = viewerId;
  }
  if (engine.viewerId !== viewerId) {
    engine.viewerId = viewerId;
    engine.lastPulseAt = 0;
    engine.session = null;
    engine.status = null;
  }
  if (ledger.undo?.active && engine.lastPulseAt + HEARTBEAT_INTERVAL <= now) engine.lastPulseAt = now;
  if (engine.status?.until <= now) engine.status = null;
  pruneStrikes(engine, now);
  const missing = unresolved.filter(handle => !freshCountry(state[COUNTRY_KEY + handle], now));
  const requested = queueWork(state.enabled ? missing : [], now, tabId);
  const requestedKeys = new Set(requested.map(item => item.handle));
  for (const [handle, item] of work) {
    if (!state.enabled || item.seenAt + WORK_AGE <= now || item.tabId === tabId && !requestedKeys.has(handle)) work.delete(handle);
  }
  try {
    await advance(tabId, engine, state, ledgerKey, ledger, candidates, requested, now);
  } finally {
    engine.waiting = [...work.keys()].filter(handle => !skipped(engine, handle, Date.now())).length;
    if (JSON.stringify(engine) !== JSON.stringify(state.engine)) await saveEngine(engine);
  }
  const skip = Object.fromEntries(handles.filter(handle => skipped(engine, handle, Date.now()))
    .map(handle => [handle, engine.strikes[handle].until]));
  return { ok: true, skip };
}

async function startUndo(viewerId) {
  if (typeof viewerId !== "string" || !USER_ID.test(viewerId)) return { count: 0 };
  const key = MUTES_KEY + viewerId;
  const { engine, [key]: stored } = await chrome.storage.local.get({ engine: EMPTY_ENGINE, [key]: null });
  if (engine.viewerId !== viewerId) return { ok: false };
  const ledger = readLedger(stored);
  if (!ledger.entries.length) {
    await chrome.storage.local.set({ muteOnX: false });
    return { count: 0 };
  }
  if (!ledger.undo?.active) {
    const entries = ledger.entries.map(({ id, handle }) => ({ id, handle }));
    await chrome.storage.local.set({ [key]: { entries, undo: { active: true } }, muteOnX: false });
  }
  return { count: ledger.entries.length };
}

function validHandles(handles) {
  return Array.isArray(handles) && handles.every(handle => typeof handle === "string" && HANDLE.test(handle));
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const isPulse = message.kind === "pulse" && sender.tab && sender.frameId === 0 &&
    HOSTS.has(sender.origin) && typeof message.viewerId === "string" && USER_ID.test(message.viewerId) &&
    validHandles(message.unresolved) && validHandles(message.candidates);
  const isUndo = message.kind === "undo" && sender.url === chrome.runtime.getURL("popup.html");
  if (!isPulse && !isUndo) return false;
  if (busy) {
    reply({ busy: true });
    return false;
  }
  busy = true;
  const task = isPulse ? pulse(sender.tab.id, message) : startUndo(message.viewerId);
  task.then(result => reply(result ?? { ok: true }), () => reply({ ok: false })).finally(() => { busy = false; });
  return true;
});
