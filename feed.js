const PULSE_INTERVAL = 3_000;
const POST_SELECTOR = 'article[data-testid="tweet"], [data-testid="UserCell"]';
const POST_PATH = /^\/(?:([a-z0-9_]{1,15})\/status|i\/web\/status)\/(\d+)\/?$/i;
const MAX_RELATIONSHIPS = 5_000;
const MAX_CONNECTS = 20;
const locations = new Map();
const rendered = new Map();
const relationships = new Map();
const requests = new Map();
const skipped = new Map();
let api;
let connected = false;
let connects = 0;
let connectTimer;
let requestNumber = 0;
let relationViewer;
let settings = DEFAULT_SETTINGS;
let activeViewer;
let ledger = readLedger();
let sentWork = false;
let frame;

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
    if (Array.isArray(data.relationships)) {
      if (data.reset || relationViewer !== data.viewerId) relationships.clear();
      relationViewer = data.viewerId;
      for (const entry of data.relationships) {
        relationships.delete(entry.userId);
        relationships.set(entry.userId, entry);
        const cached = locations.get(entry.handle);
        if (cached?.userId && cached.userId !== entry.userId) chrome.storage.local.remove(COUNTRY_KEY + entry.handle);
      }
      if (relationships.size > MAX_RELATIONSHIPS) relationships.delete(relationships.keys().next().value);
      scheduleScan();
    }
    requests.get(data.id)?.(data.result);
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
  if (!connected || message.operation !== "unmute" && !feedPath()) {
    reply({ waiting: true, bridgeUnavailable: !connected });
    return false;
  }
  const id = ++requestNumber;
  const timer = setTimeout(() => requests.get(id)?.({ networkError: true }), 18_000);
  requests.set(id, result => {
    clearTimeout(timer);
    requests.delete(id);
    reply(result);
  });
  api.postMessage({ ...message, id });
  return true;
});

function signedInId() {
  const value = document.cookie.match(/(?:^|;\s*)twid=(?:u%3D|u=)(\d+)(?:;|$)/i);
  return value && /(?:^|;\s*)ct0=[^;]+/.test(document.cookie) ? value[1] : null;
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

function relation(handle, userId, id) {
  const entry = id === relationViewer ? relationships.get(userId) : undefined;
  return entry && (!entry.handle || entry.handle === handle) ? entry : undefined;
}

function applyPost(state, id) {
  const entry = locations.get(state.handle);
  const tag = settings.enabled && freshCountry(entry) && entry.country;
  if (tag) {
    if (state.badge.textContent !== tag) state.badge.textContent = tag;
    if (state.badge.parentElement !== state.name) state.name.append(state.badge);
  } else {
    state.badge.remove();
  }

  const matched = Boolean(tag && id && entry.userId !== id && relation(state.handle, entry.userId, id)?.following === false &&
    !isExempt(settings, state.handle) && matchesPlace(tag, settings.picks));
  state.post.classList.toggle("country-mute-hidden", matched && settings.mode === "hide");
  setBlur(state, matched && settings.mode === "blur" && !state.revealed);
}

async function loadLocations(handles) {
  const keys = handles.map(handle => COUNTRY_KEY + handle);
  const entries = await chrome.storage.local.get(keys);
  for (const handle of handles) {
    if (locations.get(handle) === null) locations.set(handle, entries[COUNTRY_KEY + handle] ?? null);
  }
  scheduleScan();
}

function scan() {
  frame = undefined;
  const live = new Set();
  const handles = new Set();
  const missing = [];
  const id = signedInId();
  if (settings.enabled && feedPath()) {
    for (const post of document.querySelectorAll(POST_SELECTOR)) {
      const author = authorFor(post);
      if (!author) continue;
      live.add(post);
      handles.add(author.handle);
      if (!locations.has(author.handle)) {
        locations.set(author.handle, null);
        missing.push(author.handle);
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
  for (const handle of locations.keys()) {
    if (!handles.has(handle)) locations.delete(handle);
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
    activeViewer = null;
    return;
  }
  const changedViewer = activeViewer !== id;
  if (changedViewer) {
    const key = MUTES_KEY + id;
    ledger = readLedger((await chrome.storage.local.get(key))[key]);
    activeViewer = id;
  }
  const unresolved = new Set();
  const candidates = new Set();
  if (settings.enabled && feedPath() && document.visibilityState === "visible") {
    if (frame !== undefined) cancelAnimationFrame(frame);
    scan();
    for (const { post, handle } of rendered.values()) {
      if (!onScreen(post)) continue;
      const entry = locations.get(handle);
      if (!freshCountry(entry)) {
        if (!(skipped.get(handle) > Date.now())) unresolved.add(handle);
        continue;
      }
      if (!entry.userId || entry.userId === id || isExempt(settings, handle) ||
          !matchesPlace(entry.country, settings.picks)) continue;
      const known = relation(handle, entry.userId, id);
      if (known?.handle === handle && known.following === false && known.muting === false && settings.muteOnX &&
          !ledger.undo?.active && !(skipped.get(handle) > Date.now()) &&
          !ledger.entries.some(row => row.id === entry.userId)) candidates.add(handle);
    }
  }
  const hasWork = Boolean(unresolved.size || candidates.size || ledger.undo?.active);
  if (!changedViewer && !hasWork && !sentWork) return;
  const result = await chrome.runtime.sendMessage({
    kind: "pulse", viewerId: id, unresolved: [...unresolved], candidates: [...candidates]
  });
  for (const [handle, until] of Object.entries(result?.skip ?? {})) skipped.set(handle, until);
  sentWork = hasWork || result?.ok !== true;
}

async function startFeed() {
  settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["href"] });
  window.navigation?.addEventListener("currententrychange", scheduleScan);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let update = false;
    for (const [key, change] of Object.entries(changes)) {
      if (Object.hasOwn(DEFAULT_SETTINGS, key)) settings[key] = change.newValue ?? DEFAULT_SETTINGS[key];
      else if (key === MUTES_KEY + activeViewer) ledger = readLedger(change.newValue);
      else if (key.startsWith(COUNTRY_KEY) && locations.has(key.slice(COUNTRY_KEY.length))) {
        locations.set(key.slice(COUNTRY_KEY.length), change.newValue ?? null);
      } else continue;
      update = true;
    }
    if (update) scheduleScan();
  });
  function pulse() {
    if (!globalThis.chrome?.runtime?.id) {
      observer.disconnect();
      window.navigation?.removeEventListener("currententrychange", scheduleScan);
      if (frame !== undefined) cancelAnimationFrame(frame);
      api?.close();
      for (const state of rendered.values()) clearPost(state);
      return;
    }
    sendPulse().catch(() => {}).finally(() => setTimeout(pulse, PULSE_INTERVAL));
  }
  scheduleScan();
  pulse();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => startFeed().catch(() => {}), { once: true });
} else {
  startFeed().catch(() => {});
}
