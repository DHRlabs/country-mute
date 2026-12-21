const PULSE_IDLE = 3_000;
const PULSE_ACTIVE = 1_000;
const PULSE_CHAIN = 450;
const POST_SELECTOR = 'article[data-testid="tweet"], [data-testid="UserCell"]';
const POST_PATH = /^\/(?:([a-z0-9_]{1,15})\/status|i\/web\/status)\/(\d+)\/?$/i;
const MAX_USERS = 5_000;
const MAX_CONNECTS = 20;
const locations = new Map();
const rendered = new Map();
const handleToId = new Map();
const idToHandle = new Map();
const invalidated = new Map();
const requests = new Map();
let api;
let connected = false;
let authorized = false;
let connects = 0;
let connectTimer;
let requestNumber = 0;
let settings = DEFAULT_SETTINGS;
let activeViewer;
let following = { viewerId: null };
let followingTimer;
let ledger = readLedger();
let sentWork = false;
let frame;
let discardedThrough = 0;

// Keep invalidated bindings so late replies from older requests cannot restore them.
function invalidate(key, seq) {
  invalidated.delete(key);
  invalidated.set(key, seq);
  if (invalidated.size > MAX_USERS) {
    const [oldKey, oldSeq] = invalidated.entries().next().value;
    invalidated.delete(oldKey);
    discardedThrough = Math.max(discardedThrough, oldSeq);
  }
}

function learn({ seq, users: batch }) {
  for (const { id, handle } of batch) {
    const handleKey = "@" + handle;
    const curHandle = handleToId.get(handle);
    const curId = idToHandle.get(id);
    if (seq <= (curHandle?.seq ?? invalidated.get(handleKey) ?? discardedThrough) ||
        seq <= (curId?.seq ?? invalidated.get(id) ?? discardedThrough)) continue;
    if (curHandle && curHandle.id !== id && idToHandle.get(curHandle.id)?.handle === handle) {
      idToHandle.delete(curHandle.id);
      invalidate(curHandle.id, seq);
    }
    if (curId && curId.handle !== handle && handleToId.get(curId.handle)?.id === id) {
      handleToId.delete(curId.handle);
      invalidate("@" + curId.handle, seq);
    }
    handleToId.delete(handle);
    handleToId.set(handle, { id, seq });
    idToHandle.set(id, { handle, seq });
    invalidated.delete(handleKey);
    invalidated.delete(id);
    if (handleToId.size > MAX_USERS) {
      const [oldHandle, old] = handleToId.entries().next().value;
      handleToId.delete(oldHandle);
      idToHandle.delete(old.id);
      invalidate("@" + oldHandle, old.seq);
      invalidate(old.id, old.seq);
    }
  }
  if (batch.length) scheduleScan();
}

function currentUserId(handle) {
  const entry = handleToId.get(handle);
  return entry && idToHandle.get(entry.id)?.handle === handle ? entry.id : undefined;
}

function connect() {
  clearTimeout(connectTimer);
  if (connected || connects >= MAX_CONNECTS || !globalThis.chrome?.runtime?.id) return;
  connects += 1;
  api?.close();
  const channel = new MessageChannel();
  api = channel.port1;
  api.onmessage = ({ data }) => {
    if (data.ready) {
      connected = true;
      clearTimeout(connectTimer);
      document.removeEventListener("country-mute:ready", onReady);
    }
    if (data.authorized) authorized = true;
    if (Array.isArray(data.users)) learn(data);
    const pending = requests.get(data.id);
    if (data.trigger) pending?.prepare(data.trigger);
    else pending?.finish(data.result);
  };
  window.postMessage("country-mute:connect", location.origin, [channel.port2]);
  connectTimer = setTimeout(connect, 500);
}

function onReady() {
  connects = 0;
  connect();
}

document.addEventListener("country-mute:ready", onReady);
connect();

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.kind !== "x-operation" || sender.id !== chrome.runtime.id) return false;
  if (!connected || Date.now() > message.deadline) {
    reply(Number.isFinite(message.deadline) ? { skip: true } : { networkError: true });
    return false;
  }
  const id = ++requestNumber;
  const timer = setTimeout(() => finish({ networkError: true }), 18_000);
  function finish(result) {
    clearTimeout(timer);
    requests.delete(id);
    reply(result);
  }
  const { consent, ...request } = message;
  requests.set(id, {
    finish,
    async prepare(trigger) {
      const { targetId, viewerId, handle, deadline, operation } = request;
      const ledgerKey = MUTES_KEY + viewerId;
      let state;
      try {
        state = await chrome.storage.local.get({ ...DEFAULT_SETTINGS, [COUNTRY_KEY + targetId]: null, [ledgerKey]: null });
      } catch {
        if (requests.has(id)) finish({ skip: true });
        return;
      }
      if (!requests.has(id)) return;
      const current = readLedger(state[ledgerKey]);
      const recorded = current.entries.some(entry => entry.id === targetId);
      const allowed = operation === "unmute" ? current.undo?.active && recorded :
        operation === "mute" && consent && !recorded && !current.undo?.active &&
        currentUserId(handle) === targetId && muteConsent(state, targetId, handle) === consent;
      if (!allowed || signedInId() !== viewerId || Date.now() > deadline) return finish({ skip: true });
      document.dispatchEvent(new Event(trigger));
    }
  });
  api.postMessage({ ...request, id });
  return true;
});

function signedInId() {
  const value = document.cookie.match(/(?:^|;\s*)twid=(?:u%3D|u=)(\d+)(?:;|$)/i);
  return value && /(?:^|;\s*)ct0=[^;]+/.test(document.cookie) ? value[1] : null;
}

function setFollowing(viewerId, stored) {
  if (signedInId() !== viewerId) return;
  clearTimeout(followingTimer);
  following = { viewerId };
  const now = Date.now();
  if (viewerId && Array.isArray(stored?.ids) && freshFollowing(stored, FOLLOWING_AGE, now)) {
    following = { viewerId, ids: new Set(stored.ids), startedAt: stored.startedAt };
    followingTimer = setTimeout(scheduleScan, stored.startedAt + FOLLOWING_AGE - now);
  }
  scheduleScan();
}

function syncViewerFollowing(viewerId) {
  if (following.viewerId === viewerId) return;
  setFollowing(viewerId);
  if (!viewerId) return;
  const pending = following;
  const key = FOLLOWING_KEY + viewerId;
  chrome.storage.local.get(key).then(values => {
    if (following === pending) setFollowing(viewerId, values[key]);
  }).catch(() => {});
}

function followingIds(viewerId, age = FOLLOWING_AGE) {
  return viewerId && following.viewerId === viewerId && freshFollowing(following, age) ? following.ids : null;
}

function feedPath() {
  const path = location.pathname.replace(/\/$/, "") || "/";
  return path === "/" || path === "/home" || path === "/search" || POST_PATH.test(path);
}

function profileHandle(link) {
  if (!link || link.origin !== location.origin) return null;
  return link.pathname.match(/^\/([a-z0-9_]{1,15})\/?$/i)?.[1].toLowerCase();
}

function authorFor(post) {
  if (post.parentElement.closest("article")) return null;
  if (post.matches('[data-testid="UserCell"]')) {
    if (location.pathname.replace(/\/$/, "") !== "/search" ||
        !post.closest('[data-testid="primaryColumn"]')) return null;
    const header = post.querySelector('[data-testid="User-Name"]') ?? post;
    const name = Array.from(header.querySelectorAll("a[href]")).find(link => profileHandle(link) && link.textContent.trim());
    const handle = profileHandle(name);
    return handle ? { name, handle, identity: handle } : null;
  }

  const header = post.querySelector('[data-testid="User-Name"]');
  if (!header || header.closest("article") !== post) return null;
  const links = Array.from(header.querySelectorAll("a[href]"));
  const permalink = Array.from(header.querySelectorAll('a[href*="/status/"]'))
    .map(link => link.pathname.match(POST_PATH)).find(Boolean);
  const handle = permalink?.[1]?.toLowerCase() ?? profileHandle(links.find(link => profileHandle(link)));
  const name = links.find(link => profileHandle(link) === handle && link.textContent.trim());
  if (!name || !handle) return null;
  const body = post.querySelector('[data-testid="tweetText"]');
  return { name, handle, identity: handle + ":" + (permalink?.[2] ?? body?.textContent ?? "") };
}

function removeReveal(state) {
  const cell = state.reveal.parentElement;
  state.reveal.remove();
  if (cell && !cell.querySelector(":scope > .country-mute-reveal")) cell.classList.remove("country-mute-reveal-cell");
}

function setBlur(state, blur) {
  const post = state.post;
  if (!blur) {
    if (post.classList.contains("country-mute-blurred")) {
      post.classList.remove("country-mute-blurred");
      post.inert = false;
    }
    removeReveal(state);
    return;
  }
  const cell = post.parentElement?.closest('[data-testid="cellInnerDiv"]') ?? post.parentElement;
  if (!cell) return;
  post.classList.add("country-mute-blurred");
  post.inert = true;
  if (state.reveal.parentElement !== cell) {
    removeReveal(state);
    if (getComputedStyle(cell).position === "static") cell.classList.add("country-mute-reveal-cell");
    cell.append(state.reveal);
  }
}

function clearPost(state) {
  state.badge.remove();
  state.post.classList.remove("country-mute-hidden");
  setBlur(state, false);
}

function addPost(post, author) {
  const badge = document.createElement("span");
  badge.className = "country-mute-tag";
  badge.title = "Account based in";
  const reveal = document.createElement("button");
  reveal.className = "country-mute-reveal";
  reveal.type = "button";
  reveal.textContent = "Show post";
  const state = { ...author, post, badge, reveal, revealed: false };
  reveal.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    state.revealed = true;
    setBlur(state, false);
    state.name.focus({ preventScroll: true });
  });
  return state;
}

function applyPost(state, id) {
  const userId = currentUserId(state.handle);
  const entry = userId && locations.get(userId);
  const tag = settings.enabled && freshCountry(entry) && entry.country;
  if (tag) {
    if (state.badge.textContent !== tag) state.badge.textContent = tag;
    if (state.badge.parentElement !== state.name) state.name.append(state.badge);
  } else {
    state.badge.remove();
  }

  const followed = followingIds(id);
  const matched = Boolean(tag && followed && userId !== id && !followed.has(userId) &&
    !isExempt(settings, state.handle) && matchesPlace(tag, settings.picks));
  state.post.classList.toggle("country-mute-hidden", matched && settings.mode === "hide");
  setBlur(state, matched && settings.mode === "blur" && !state.revealed);
}

async function loadLocations(ids) {
  const entries = await chrome.storage.local.get(ids.map(id => COUNTRY_KEY + id));
  for (const id of ids) {
    if (locations.get(id) === null) locations.set(id, entries[COUNTRY_KEY + id] ?? null);
  }
  scheduleScan();
}

function scan() {
  frame = undefined;
  const live = new Set();
  const ids = new Set();
  const missing = [];
  const id = signedInId();
  syncViewerFollowing(id);
  if (settings.enabled && feedPath()) {
    for (const post of document.querySelectorAll(POST_SELECTOR)) {
      const author = authorFor(post);
      if (!author) continue;
      live.add(post);
      const userId = currentUserId(author.handle);
      if (userId) {
        ids.add(userId);
        if (!locations.has(userId)) {
          locations.set(userId, null);
          missing.push(userId);
        }
      }
      let state = rendered.get(post);
      if (!state || state.identity !== author.identity || state.name !== author.name) {
        if (state) clearPost(state);
        state = addPost(post, author);
        rendered.set(post, state);
      }
      applyPost(state, id);
    }
  }
  for (const [post, state] of rendered) {
    if (live.has(post)) continue;
    clearPost(state);
    rendered.delete(post);
  }
  for (const userId of locations.keys()) {
    if (!ids.has(userId)) locations.delete(userId);
  }
  if (missing.length) loadLocations(missing).catch(() => {});
}

function scheduleScan() {
  if (frame === undefined && globalThis.chrome?.runtime?.id) frame = requestAnimationFrame(scan);
}

function onScreen(post) {
  // A hidden post takes its position from its timeline cell.
  const cell = post.classList.contains("country-mute-hidden")
    ? post.closest('[data-testid="cellInnerDiv"]') ?? post.parentElement
    : post;
  if (!cell) return false;
  const rect = cell.getBoundingClientRect();
  return rect.width > 0 && rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
}

async function sendPulse() {
  const id = signedInId();
  if (!id) {
    if (activeViewer || following.viewerId) {
      activeViewer = null;
      syncViewerFollowing(null);
    }
    return PULSE_IDLE;
  }
  if (location.origin !== "https://x.com") {
    activeViewer = null;
    return PULSE_IDLE;
  }
  syncViewerFollowing(id);
  const changedViewer = activeViewer !== id;
  if (changedViewer) {
    const key = MUTES_KEY + id;
    ledger = readLedger((await chrome.storage.local.get(key))[key]);
    if (signedInId() !== id) return PULSE_IDLE;
    activeViewer = id;
    scheduleScan();
  }
  const visibleUnresolved = new Map();
  const offscreenUnresolved = new Map();
  const queueUnresolved = (visible, handle, userId) => {
    if (visible) {
      visibleUnresolved.set(handle, { id: userId, handle });
      offscreenUnresolved.delete(handle);
    } else if (!visibleUnresolved.has(handle)) {
      offscreenUnresolved.set(handle, { id: userId, handle });
    }
  };
  const candidates = new Map();
  const visibleFeed = settings.enabled && feedPath() && document.visibilityState === "visible";
  if (visibleFeed) {
    if (frame !== undefined) cancelAnimationFrame(frame);
    scan();
    for (const { post, handle } of rendered.values()) {
      if (!HANDLE.test(handle)) continue;
      const visible = onScreen(post);
      const userId = currentUserId(handle);
      if (!userId) {
        queueUnresolved(visible, handle, null);
        continue;
      }
      const entry = locations.get(userId);
      if (!freshCountry(entry)) {
        queueUnresolved(visible, handle, userId);
        continue;
      }
      if (!visible || userId === id || isExempt(settings, handle) || !matchesPlace(entry.country, settings.picks)) continue;
      if (settings.muteOnX && !ledger.undo?.active && !followingIds(id)?.has(userId) &&
          !ledger.entries.some(row => row.id === userId)) candidates.set(userId, handle);
    }
  }
  const unresolved = [...visibleUnresolved.values(), ...offscreenUnresolved.values()];
  const needsFollowing = visibleFeed && settings.picks.length > 0 &&
    !followingIds(id, FOLLOWING_REFRESH);
  const hasWork = Boolean(needsFollowing || unresolved.length || candidates.size || ledger.undo?.active);
  if (!changedViewer && !hasWork && !sentWork) return PULSE_IDLE;
  const candidateItems = [...candidates].map(([userId, handle]) => ({ id: userId, handle }));
  const result = await chrome.runtime.sendMessage({
    kind: "pulse", viewerId: id, ready: connected && authorized, unresolved, candidates: candidateItems
  });
  sentWork = hasWork || result?.ok !== true;
  if (result?.chain) return PULSE_CHAIN;
  if (result?.stopped) return PULSE_IDLE;
  const lookupPending = !result?.held && (result?.ok === true ? result.waiting > 0 : unresolved.length > 0);
  const pendingWork = Boolean(needsFollowing || candidates.size || ledger.undo?.active || lookupPending);
  return pendingWork ? PULSE_ACTIVE : PULSE_IDLE;
}

function onSessionChange() {
  syncViewerFollowing(signedInId());
}

async function startFeed() {
  settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["href"] });
  window.navigation?.addEventListener("currententrychange", scheduleScan);
  document.addEventListener("visibilitychange", scheduleScan);
  globalThis.cookieStore?.addEventListener("change", onSessionChange);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let update = false;
    for (const [key, change] of Object.entries(changes)) {
      if (Object.hasOwn(DEFAULT_SETTINGS, key)) settings[key] = change.newValue ?? DEFAULT_SETTINGS[key];
      else if (key === MUTES_KEY + activeViewer) ledger = readLedger(change.newValue);
      else if (key === FOLLOWING_KEY + following.viewerId) {
        setFollowing(following.viewerId, change.newValue);
        continue;
      } else if (key.startsWith(COUNTRY_KEY) && locations.has(key.slice(COUNTRY_KEY.length))) {
        locations.set(key.slice(COUNTRY_KEY.length), change.newValue ?? null);
      } else continue;
      update = true;
    }
    if (update) scheduleScan();
  });
  function cleanup() {
    observer.disconnect();
    window.navigation?.removeEventListener("currententrychange", scheduleScan);
    document.removeEventListener("visibilitychange", scheduleScan);
    globalThis.cookieStore?.removeEventListener("change", onSessionChange);
    clearTimeout(followingTimer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    api?.close();
    for (const state of rendered.values()) clearPost(state);
    rendered.clear();
  }
  function pulse() {
    if (!globalThis.chrome?.runtime?.id) return cleanup();
    sendPulse().catch(() => PULSE_IDLE).then(delay => {
      if (!globalThis.chrome?.runtime?.id) return cleanup();
      setTimeout(pulse, delay ?? PULSE_IDLE);
    });
  }
  scheduleScan();
  pulse();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => startFeed().catch(() => {}), { once: true });
} else {
  startFeed().catch(() => {});
}
