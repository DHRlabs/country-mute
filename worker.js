importScripts("places.js", "shared.js", "errors.js");

const ENGINE_VERSION = 3;
const WRITE_INTERVAL = 30_000;
const DISPATCH_WINDOW = 5_000;
const WRITES_PER_HOUR = 60;
const CHECKS_PER_HOUR = 60;
const LOOKUP_INTERVAL = 20_000;
const HEARTBEAT_INTERVAL = 10_000;
const TAB_WAIT_AGE = 30_000;
const ORIGIN = "https://x.com";
const OPERATIONS = {
  about: { queue: "lookup", scope: "account", about: true },
  following: { queue: "lookup", scope: "non-account", about: false },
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
  nextLookupAt: 0,
  lastWriteAt: 0,
  writeTimes: [],
  checkTimes: [],
  lastLookupKind: null,
  holds: { lookup: null, write: null },
  sessions: {},
  strikes: {},
  checked: {},
  rejects: {},
  rejectedQueries: []
};
const tabWaiting = new Map();
let busy = false;
let waitingChanged = false;

function normalizeHold(hold, now) {
  const kind = hold?.kind ?? hold?.reason;
  if (!hold || !(hold.until > now) || !Object.hasOwn(HOLD_REASONS, kind)) return null;
  return { kind, step: Number.isInteger(hold.step) ? hold.step : 0, until: hold.until };
}

function migrateEngine(stored, now) {
  if (stored?.version === ENGINE_VERSION) {
    const rejects = Object.fromEntries(Object.entries(stored.rejects ?? {}).map(([query, row]) =>
      [query, row.times ? row : { id: row.id, times: { [row.viewerId]: [row.at] } }]));
    return {
      engine: {
        ...EMPTY_ENGINE,
        ...stored,
        holds: { lookup: null, write: null, ...stored.holds },
        sessions: stored.sessions ?? {},
        strikes: stored.strikes ?? {},
        checked: stored.checked ?? {},
        rejects,
        rejectedQueries: Array.isArray(stored.rejectedQueries) ? stored.rejectedQueries : [],
        writeTimes: Array.isArray(stored.writeTimes) ? stored.writeTimes : [],
        checkTimes: Array.isArray(stored.checkTimes) ? stored.checkTimes : []
      },
      migrated: false
    };
  }
  const engine = structuredClone(EMPTY_ENGINE);
  if (stored && typeof stored === "object") {
    const rawWrites = [
      ...(Array.isArray(stored.writeTimes) ? stored.writeTimes : []),
      ...(Array.isArray(stored.mutationTimes) ? stored.mutationTimes : [])
    ].filter(time => typeof time === "number" && Number.isFinite(time) && time > now - HOUR);
    engine.writeTimes = [...new Set(rawWrites)].sort((a, b) => a - b);
    const fromNext = typeof stored.nextMutationAt === "number" && stored.nextMutationAt > 0
      ? stored.nextMutationAt - WRITE_INTERVAL : 0;
    engine.lastWriteAt = Math.max(
      typeof stored.lastWriteAt === "number" ? stored.lastWriteAt : 0,
      fromNext,
      engine.writeTimes.at(-1) ?? 0
    );
    if (typeof stored.nextLookupAt === "number") engine.nextLookupAt = stored.nextLookupAt;
    if (typeof stored.viewerId === "string" && USER_ID.test(stored.viewerId)) engine.viewerId = stored.viewerId;
    engine.holds.lookup = normalizeHold(stored.holds?.lookup ?? stored.lookup, now);
    engine.holds.write = normalizeHold(stored.holds?.write ?? stored.mute, now);
    if (stored.sessions && typeof stored.sessions === "object") {
      for (const [vid, row] of Object.entries(stored.sessions)) {
        if (USER_ID.test(vid) && row?.kind === "session") engine.sessions[vid] = row;
      }
    } else if (stored.session && engine.viewerId) {
      engine.sessions[engine.viewerId] = {
        kind: "session",
        step: Number.isInteger(stored.session.step) ? stored.session.step : 0,
        until: Number.isFinite(stored.session.until) ? stored.session.until : 0
      };
    }
    if (Array.isArray(stored.rejectedQueries)) engine.rejectedQueries = [...new Set(stored.rejectedQueries)];
  }
  return { engine, migrated: true };
}

async function removeLegacyCountryKeys() {
  const all = await chrome.storage.local.get(null);
  const legacy = Object.keys(all).filter(key => key.startsWith("country:"));
  if (legacy.length) await chrome.storage.local.remove(legacy);
}

function saveEngine(engine) {
  return chrome.storage.local.set({ engine });
}

function clearWaitingId(id) {
  for (const [tabId, row] of tabWaiting) {
    row.ids.delete(id);
    if (!row.ids.size) tabWaiting.delete(tabId);
  }
}

function updateWaiting(engine, enabled, now) {
  const ids = new Set();
  let until = Infinity;
  for (const [tabId, row] of tabWaiting) {
    const expires = row.at + TAB_WAIT_AGE;
    if (expires <= now) {
      tabWaiting.delete(tabId);
      continue;
    }
    if (!enabled || row.viewerId !== engine.viewerId) continue;
    for (const id of row.ids) {
      if (skipped(engine, row.viewerId, id, now)) continue;
      ids.add(id);
      until = Math.min(until, expires);
    }
  }
  if (!ids.size) until = 0;
  if (engine.waiting === ids.size && engine.waitingUntil === until) return false;
  engine.waiting = ids.size;
  engine.waitingUntil = until;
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
  result.kind = settle(engine, meta.queue, { viewerId, id: data.targetId, about: meta.about, scope: meta.scope }, result, Date.now());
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
    writing ? payload => payload?.id === data.targetId ? null : "target" : undefined);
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

async function lookup(tab, engine, viewerId, item) {
  engine.nextLookupAt = Date.now() + LOOKUP_INTERVAL;
  engine.lastLookupKind = "about";
  await saveEngine(engine);
  const result = await xOperation(tab, engine, viewerId, "about", {
    targetId: item.id, handle: item.handle, rejected: engine.rejectedQueries
  }, data => data?.unavailable || data?.id === item.id ? null : "target");
  if (!result.ok || result.viewerChanged) return;
  const { id, country, unavailable } = result.data;
  const fetchedAt = Date.now();
  if (unavailable) {
    await chrome.storage.local.set({ [COUNTRY_KEY + item.id]: { country: "", fetchedAt } });
    clearWaitingId(item.id);
    return;
  }
  if (USER_ID.test(id ?? "")) {
    await chrome.storage.local.set({ [COUNTRY_KEY + id]: { country, fetchedAt } });
    clearWaitingId(id);
  }
}

function memoSkipped(engine, viewerId, id, now) {
  return engine.checked[viewerTargetKey(viewerId, id)] > now;
}

async function addMute(tab, engine, viewerId, state, ledgerKey, ledger, candidates, now) {
  if (engine.checkTimes.length >= CHECKS_PER_HOUR) return false;
  const item = candidates.find(({ id, handle }) => id !== viewerId && !skipped(engine, viewerId, id, now) &&
    !memoSkipped(engine, viewerId, id, now) && muteConsent(state, id, handle, now) &&
    !ledger.entries.some(mute => mute.id === id));
  if (!item) return false;
  const consent = muteConsent(state, item.id, item.handle, now);
  const check = await timedX(tab, engine, viewerId, "relationship", { targetId: item.id });
  if (check.kind !== "ok" || check.viewerChanged) return true;
  const relation = check.data;
  if (relation?.id !== item.id) return true;
  if (relation.following !== false || relation.muting !== false) {
    if (relation.following === true || relation.muting === true) {
      engine.checked[viewerTargetKey(viewerId, item.id)] = Date.now() + DAY;
    }
    return true;
  }
  const fresh = await chrome.storage.local.get({ ...DEFAULT_SETTINGS, [COUNTRY_KEY + item.id]: null, [ledgerKey]: null });
  const freshNow = Date.now();
  const freshLedger = readLedger(fresh[ledgerKey]);
  if (muteConsent(fresh, item.id, item.handle, freshNow) !== consent || freshLedger.undo?.active ||
      freshLedger.entries.some(mute => mute.id === item.id) || sessionStopped(engine, viewerId, freshNow)) return true;
  const result = await timedX(tab, engine, viewerId, "mute", { targetId: item.id, handle: item.handle, consent });
  if (result.kind === "target" && !result.invalid) engine.muteRejectedBy = viewerId;
  else if (result.kind !== "skip" && engine.muteRejectedBy === viewerId) delete engine.muteRejectedBy;
  if (result.kind === "ok") {
    ledger.entries = [...freshLedger.entries, item];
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

async function advance(tab, engine, viewerId, state, ledgerKey, ledger, followingFresh, { unresolved, candidates }, now) {
  const stopped = sessionStopped(engine, viewerId, now);
  const canWrite = !stopped && !(engine.holds.write?.until > now) && engine.lastWriteAt + WRITE_INTERVAL <= now &&
    engine.writeTimes.length < WRITES_PER_HOUR;
  const canLookup = !stopped && !(engine.holds.lookup?.until > now) && engine.nextLookupAt <= now;
  if (canWrite && ledger.undo?.active) {
    await undoMute(tab, engine, viewerId, ledger, now);
    return true;
  }
  if (!state.enabled) return false;
  if (canLookup && state.picks.length > 0 && !followingFresh) {
    await syncFollowing(tab, engine, viewerId, now);
    return true;
  }
  const preferLookup = engine.lastLookupKind === "check" && unresolved.length > 0;
  if (!preferLookup && canWrite && canLookup && state.muteOnX && !ledger.undo?.active &&
      await addMute(tab, engine, viewerId, state, ledgerKey, ledger, candidates, now)) return true;
  if (!canLookup) return false;
  const pendingIds = new Set(Object.values(engine.rejects).map(row => row.id));
  const item = unresolved.findLast(row => !pendingIds.has(row.id)) ?? unresolved.at(-1);
  if (item) {
    await lookup(tab, engine, viewerId, item);
    return true;
  }
  return false;
}

async function pulse(tab, message) {
  const { viewerId, ready, unresolved, candidates } = message;
  const contribution = { viewerId, documentId: tab.documentId, ids: new Set(), at: Date.now() };
  tabWaiting.set(tab.id, contribution);
  const ledgerKey = MUTES_KEY + viewerId;
  const followingKey = FOLLOWING_KEY + viewerId;
  const items = [...unresolved, ...candidates];
  const defaults = { ...DEFAULT_SETTINGS, engine: null, [ledgerKey]: null, [followingKey]: null };
  for (const { id } of items) defaults[COUNTRY_KEY + id] = null;
  const state = await chrome.storage.local.get(defaults);
  const now = Date.now();
  const { engine, migrated } = migrateEngine(state.engine, now);
  if (migrated) await removeLegacyCountryKeys();
  const ledger = readLedger(state[ledgerKey]);
  const { entries, undo } = ledger;
  let dirty = pruneEngine(engine, now) || migrated;
  if (engine.viewerId !== viewerId) {
    engine.viewerId = viewerId;
    dirty = true;
  }
  if (ready && ledger.undo?.active && engine.lastPulseAt + HEARTBEAT_INTERVAL <= now) {
    engine.lastPulseAt = now;
    dirty = true;
  }
  const unknown = state.enabled ? unresolved.filter(({ id }) => !freshCountry(state[COUNTRY_KEY + id], now)) : [];
  contribution.ids = new Set(unknown.map(row => row.id));
  const missing = unknown.filter(({ id }) => !skipped(engine, viewerId, id, now));
  const following = state[followingKey];
  const followingFresh = Array.isArray(following?.ids) && freshFollowing(following, FOLLOWING_REFRESH, now);
  try {
    if (ready && tabWaiting.get(tab.id) === contribution &&
        await advance(tab, engine, viewerId, state, ledgerKey, ledger, followingFresh, { unresolved: missing, candidates }, now)) {
      dirty = true;
    }
  } finally {
    const changed = updateWaiting(engine, state.enabled, Date.now());
    if (entries !== ledger.entries || undo !== ledger.undo) {
      await chrome.storage.local.set({ engine, [ledgerKey]: ledger });
    } else if (changed || dirty) await saveEngine(engine);
  }
  return { ok: true };
}

async function startUndo(viewerId) {
  if (typeof viewerId !== "string" || !USER_ID.test(viewerId)) return { count: 0 };
  const key = MUTES_KEY + viewerId;
  const { engine: storedEngine, [key]: stored } = await chrome.storage.local.get({ engine: null, [key]: null });
  const { engine, migrated } = migrateEngine(storedEngine, Date.now());
  if (migrated) {
    await saveEngine(engine);
    await removeLegacyCountryKeys();
  }
  if (engine.viewerId !== viewerId) return { ok: false };
  const ledger = readLedger(stored);
  if (!ledger.entries.length) {
    await chrome.storage.local.set({ muteOnX: false });
    return { count: 0 };
  }
  if (!ledger.undo?.active) await chrome.storage.local.set({ [key]: { entries: ledger.entries, undo: { active: true } }, muteOnX: false });
  return { count: ledger.entries.length };
}

function validItems(items) {
  return Array.isArray(items) && items.every(item => typeof item?.id === "string" && USER_ID.test(item.id) &&
    typeof item.handle === "string" && HANDLE.test(item.handle));
}

function finishWork() {
  busy = false;
  if (!waitingChanged) return;
  waitingChanged = false;
  busy = true;
  chrome.storage.local.get({ enabled: true, engine: null }).then(({ enabled, engine: stored }) => {
    if (stored?.version !== ENGINE_VERSION) return;
    const now = Date.now();
    const { engine } = migrateEngine(stored, now);
    if (updateWaiting(engine, enabled, now)) return saveEngine(engine);
  }).catch(() => {}).finally(finishWork);
}

function retireTab(tabId, documentId) {
  if (documentId && tabWaiting.get(tabId)?.documentId !== documentId) return;
  if (!tabWaiting.delete(tabId)) return;
  waitingChanged = true;
  if (!busy) finishWork();
}

chrome.tabs.onRemoved.addListener(tabId => retireTab(tabId));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading") retireTab(tabId);
});

chrome.runtime.onInstalled.addListener(() => {
  if (busy) return;
  busy = true;
  chrome.storage.local.get({ engine: null }).then(({ engine: stored }) => {
    const { engine, migrated } = migrateEngine(stored, Date.now());
    if (migrated) return saveEngine(engine).then(removeLegacyCountryKeys);
  }).catch(() => {}).finally(finishWork);
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const isFeed = sender.tab && sender.frameId === 0 && sender.origin === ORIGIN;
  if (isFeed && message.kind === "retire") {
    retireTab(sender.tab.id, sender.documentId);
    return false;
  }
  const isPulse = isFeed && message.kind === "pulse" &&
    typeof message.viewerId === "string" && USER_ID.test(message.viewerId) && typeof message.ready === "boolean" &&
    validItems(message.unresolved) && validItems(message.candidates);
  const isUndo = message.kind === "undo" && sender.url === chrome.runtime.getURL("popup.html");
  if (!isPulse && !isUndo) return false;
  if (busy) {
    reply({ busy: true });
    return false;
  }
  busy = true;
  const task = isPulse ? pulse({ id: sender.tab.id, documentId: sender.documentId }, message) : startUndo(message.viewerId);
  task.then(result => reply(result ?? { ok: true }), () => reply({ ok: false })).finally(finishWork);
  return true;
});
