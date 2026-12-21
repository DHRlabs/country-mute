const $ = selector => document.querySelector(selector);
const master = $("[data-master]");
const body = $("[data-body]");
const mute = $("[data-mute]");
const chips = $("[data-chips]");
const search = $("[data-search]");
const quick = $("[data-quick]");
const regionsBox = $("[data-regions]");
const handleInput = $("[data-handle-input]");
const handleError = $("[data-handle-err]");
const handles = $("[data-handles]");
const confirmBox = $("[data-confirm]");
const settingSections = document.querySelectorAll("[data-setting-section]");
const undoButton = $("[data-undo]");
const undoYes = $("[data-undo-yes]");
const undoCancel = $("[data-undo-cancel]");
const undoResult = $("[data-undo-result]");
const modeButtons = document.querySelectorAll("[data-mode]");
const FEW = 3; // at most this many picks in a region show as single-country chips
const TICK_ICON = '<svg viewBox="0 0 24 24"><path class="t-check" d="M5 12.5l4.5 4.5L19 7.5"/><path class="t-dash" d="M6 12h12"/></svg>';
const REMOVE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const CHEVRON_ICON = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

const regionViews = [];
const openRegions = new Set();
let searchFlips = new Set();
let picked = new Set();
let settings;
let engine = {};
let ledger = readLedger();
let viewerId = null;
let statusTimer;
let undoMessage = "";

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function checkbox(country) {
  const box = node("input", "ck");
  box.type = "checkbox";
  if (country) box.dataset.country = country;
  const tick = node("span", "tick");
  tick.setAttribute("aria-hidden", "true");
  tick.innerHTML = TICK_ICON;
  return [box, tick];
}

function fade(panel) {
  panel.classList.toggle("more", panel.scrollTop + panel.clientHeight < panel.scrollHeight - 2);
}

function buildPicker() {
  for (const name of QUICK_PICKS) {
    const label = node("label", "qp");
    label.dataset.quickPick = name;
    label.append(...checkbox(name), node("span", "qp-name", name));
    quick.append(label);
  }
  REGIONS.forEach((region, index) => {
    const wrap = node("div", "rg");
    const head = node("div", "rg-head");
    const all = node("label", "rg-all");
    const [box, tick] = checkbox();
    box.dataset.all = index;
    box.setAttribute("aria-label", "All of " + region.name);
    all.append(box, tick);
    const toggle = node("button", "rg-toggle");
    toggle.type = "button";
    toggle.dataset.toggle = index;
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", "rg-panel-" + index);
    const count = node("span", "rg-count");
    toggle.append(node("span", "rg-name", region.name), count);
    toggle.insertAdjacentHTML("beforeend", CHEVRON_ICON);
    head.append(all, toggle);
    const panel = node("div", "rg-panel");
    panel.id = "rg-panel-" + index;
    panel.hidden = true;
    for (const country of region.countries) {
      const row = node("label", "opt");
      row.dataset.row = country;
      row.append(...checkbox(country), node("span", "opt-name", country));
      panel.append(row);
    }
    wrap.append(head, panel);
    regionsBox.append(wrap);
    panel.addEventListener("scroll", () => fade(panel), { passive: true });
    regionViews.push({ region, index, wrap, box, toggle, count, panel });
  });
}

function pickedIn(region) {
  return region.countries.filter(country => picked.has(country));
}

function chip(label, removeKey, removeValue, regionIndex) {
  const item = node("span", "chip");
  let name;
  if (regionIndex !== undefined) {
    name = node("button", "chip-name", label);
    name.type = "button";
    name.dataset.show = regionIndex;
  } else name = node("span", "chip-name", label);
  name.title = label;
  item.append(name);
  const remove = node("button", "chip-x");
  remove.type = "button";
  remove.dataset[removeKey] = removeValue;
  remove.setAttribute("aria-label", "Remove " + label);
  remove.innerHTML = REMOVE_ICON;
  item.append(remove);
  return item;
}

function renderChips() {
  const items = [];
  for (const { region, index } of regionViews) {
    const some = pickedIn(region);
    const total = region.countries.length;
    if (!some.length) continue;
    if (some.length < total && some.length <= FEW) {
      for (const country of some) items.push(chip(country, "removeCountry", country));
      continue;
    }
    const item = chip(region.name, "removeRegion", index, index);
    if (some.length < total) {
      const left = region.countries.filter(country => !picked.has(country));
      const count = node("span", "chip-count", some.length + "/" + total);
      const detail = left.length <= 4
        ? "All of " + region.name + " except " + left.join(", ")
        : some.length + " of " + total + " picked in " + region.name;
      item.firstChild.title = detail;
      item.firstChild.after(count);
      item.lastChild.setAttribute("aria-label", "Remove " + region.name + ", " + some.length + " of " + total);
    }
    items.push(item);
  }
  chips.replaceChildren(...items);
  $("[data-chips-empty]").hidden = items.length > 0;
  $("[data-chips-label]").hidden = items.length === 0;
}

function syncPicker() {
  for (const box of body.querySelectorAll("[data-country]")) box.checked = picked.has(box.dataset.country);
  for (const { region, box, count } of regionViews) {
    const some = pickedIn(region).length;
    const total = region.countries.length;
    box.checked = some === total;
    box.indeterminate = some > 0 && some < total;
    count.textContent = some === 0 ? String(total) : some === total ? "All " + total : some + " of " + total;
    count.classList.toggle("on", some > 0);
  }
  renderChips();
}

function applySearch() {
  const query = foldPlace(search.value.trim());
  let quickShown = 0;
  let regionsShown = 0;
  for (const label of quick.children) {
    const hit = foldPlace(label.dataset.quickPick).includes(query);
    label.hidden = !hit;
    if (hit) quickShown += 1;
  }
  for (const { region, wrap, toggle, panel } of regionViews) {
    const nameHit = foldPlace(region.name).includes(query);
    const hits = new Set(region.countries.filter(country => foldPlace(country).includes(query)));
    const narrow = Boolean(query) && !nameHit;
    let open;
    if (!query) open = openRegions.has(region.name);
    else open = (narrow && hits.size > 0) !== searchFlips.has(region.name);
    wrap.hidden = Boolean(query) && !nameHit && hits.size === 0;
    if (!wrap.hidden) regionsShown += 1;
    for (const row of panel.children) row.hidden = narrow && !hits.has(row.dataset.row);
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  }
  $("[data-quick-wrap]").hidden = quickShown === 0;
  $("[data-regions-wrap]").hidden = regionsShown === 0;
  $("[data-noresults]").hidden = quickShown + regionsShown > 0;
  for (const { panel } of regionViews) fade(panel);
}

function renderHandles() {
  handles.replaceChildren(...settings.neverHide.map(handle => {
    const row = node("li");
    const name = "@" + handle;
    const remove = node("button", "btn small", "Remove");
    remove.type = "button";
    remove.dataset.removeHandle = handle;
    remove.setAttribute("aria-label", "Remove " + name);
    row.append(node("span", "hname", name), remove);
    return row;
  }));
  $("[data-handles-empty]").hidden = settings.neverHide.length > 0;
}

function renderSwitches() {
  master.checked = settings.enabled;
  mute.checked = settings.muteOnX;
  for (const section of settingSections) {
    section.classList.toggle("is-off", !settings.enabled);
    section.inert = !settings.enabled;
  }
  body.inert = !confirmBox.hidden;
  $(".top").inert = !confirmBox.hidden;
  $("[data-offnote]").hidden = settings.enabled;
  for (const button of modeButtons) button.setAttribute("aria-pressed", String(button.dataset.mode === settings.mode));
}

function renderStatus() {
  clearTimeout(statusTimer);
  $("[data-muted-count]").textContent = ledger.entries.length.toLocaleString("en-US");
  const now = Date.now();
  const undoing = ledger.undo?.active;
  const holds = activeHolds(engine, now);
  const waiting = settings.enabled && engine.waitingUntil > now ? engine.waiting : 0;
  const status = holds.length ? holdText(holds) : waiting.toLocaleString("en-US") + " waiting";
  const rejected = settings.muteOnX && viewerId && engine.muteRejectedBy === viewerId;
  $("[data-queue-status]").textContent = status + (rejected ? " X rejected a mute request." : "");
  undoButton.disabled = Boolean(undoing);
  const idleAt = (engine.lastPulseAt ?? 0) + UNDO_IDLE;
  if (undoing) {
    const hint = idleAt <= now ? " Open X to continue." : "";
    undoResult.textContent = "Undo is running. " + ledger.entries.length + " remaining." + hint;
  } else if (undoMessage) {
    undoResult.textContent = undoMessage;
  } else if (ledger.undo) {
    if (!ledger.entries.length) {
      undoResult.textContent = "All recorded mutes were undone.";
    } else {
      undoResult.textContent = "Undo stopped with " + ledger.entries.length + " remaining. Run Undo again to retry.";
    }
  } else undoResult.textContent = "";
  undoResult.hidden = !confirmBox.hidden || !undoResult.textContent;
  const next = Math.min(
    ...holds.map(([, hold]) => hold.until),
    waiting ? engine.waitingUntil : Infinity,
    undoing && idleAt > now ? idleAt : Infinity
  );
  if (Number.isFinite(next)) statusTimer = setTimeout(renderStatus, Math.min(next - now, 2_147_483_647));
}

function renderSetting(key) {
  if (key === "picks") {
    picked = expandPicks(settings.picks);
    syncPicker();
  } else if (key === "neverHide") renderHandles();
  else renderSwitches();
}

async function saveSetting(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

function savePicks() {
  const next = normalizePicks([...picked]);
  settings.picks = next;
  syncPicker();
  saveSetting("picks", next);
}

function closeConfirm() {
  confirmBox.hidden = true;
  renderSwitches();
  undoButton.focus();
}

async function updateStatus() {
  const state = await chrome.storage.local.get(["engine", MUTES_KEY + viewerId]);
  const nextEngine = state.engine ?? {};
  const id = nextEngine.viewerId ?? null;
  const key = MUTES_KEY + id;
  ledger = readLedger(id === viewerId ? state[key] : (await chrome.storage.local.get(key))[key]);
  engine = nextEngine;
  if (viewerId !== id || ledger.undo?.active) undoMessage = "";
  viewerId = id;
  renderStatus();
}

async function startPopup() {
  buildPicker();
  settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const migrated = normalizePicks(settings.picks);
  if (migrated.length !== settings.picks.length || migrated.some((name, index) => name !== settings.picks[index])) {
    settings.picks = migrated;
    saveSetting("picks", migrated).catch(() => {});
  }
  picked = new Set(settings.picks);
  renderSwitches();
  syncPicker();
  applySearch();
  renderHandles();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    for (const [key, change] of Object.entries(changes)) {
      if (!Object.hasOwn(DEFAULT_SETTINGS, key)) continue;
      settings[key] = change.newValue ?? DEFAULT_SETTINGS[key];
      renderSetting(key);
    }
    if (changes.engine || changes[MUTES_KEY + viewerId]) updateStatus().catch(() => {});
    else if (changes.enabled || changes.muteOnX) renderStatus();
  });
  await updateStatus();
  master.addEventListener("change", () => saveSetting("enabled", master.checked));
  mute.addEventListener("change", () => saveSetting("muteOnX", mute.checked));
  for (const button of modeButtons) button.addEventListener("click", () => saveSetting("mode", button.dataset.mode));
  search.addEventListener("input", () => {
    searchFlips = new Set();
    applySearch();
  });
  body.addEventListener("change", event => {
    const box = event.target;
    if (box.dataset.country) {
      if (box.checked) picked.add(box.dataset.country);
      else picked.delete(box.dataset.country);
      savePicks();
    } else if (box.dataset.all !== undefined) {
      const region = REGIONS[Number(box.dataset.all)];
      if (!region) return;
      for (const country of region.countries) {
        if (box.checked) picked.add(country);
        else picked.delete(country);
      }
      savePicks();
    }
  });
  regionsBox.addEventListener("click", event => {
    const toggle = event.target.closest("[data-toggle]");
    if (!toggle) return;
    const region = REGIONS[Number(toggle.dataset.toggle)];
    if (!region) return;
    const set = search.value.trim() ? searchFlips : openRegions;
    if (set.has(region.name)) set.delete(region.name);
    else set.add(region.name);
    applySearch();
  });
  chips.addEventListener("click", event => {
    const show = event.target.closest("[data-show]");
    if (show) {
      const view = regionViews[Number(show.dataset.show)];
      if (!view) return;
      search.value = "";
      searchFlips = new Set();
      openRegions.add(view.region.name);
      applySearch();
      view.wrap.scrollIntoView({ block: "nearest", behavior: "smooth" });
      view.toggle.focus({ preventScroll: true });
      return;
    }
    const remove = event.target.closest(".chip-x");
    if (!remove) return;
    if (remove.dataset.removeCountry) {
      picked.delete(remove.dataset.removeCountry);
    } else {
      const region = REGIONS[Number(remove.dataset.removeRegion)];
      if (region) for (const country of region.countries) picked.delete(country);
    }
    savePicks();
    search.focus({ preventScroll: true });
  });
  $("[data-handle-form]").addEventListener("submit", event => {
    event.preventDefault();
    const handle = handleInput.value.trim().replace(/^@+/, "");
    let error = "";
    if (!handle) error = "Type a handle first.";
    else if (!HANDLE.test(handle)) error = "Handles use letters, numbers, and underscores, 15 characters at most.";
    else if (settings.neverHide.some(entry => entry.toLowerCase() === handle.toLowerCase())) error = "That handle is already on the list.";
    handleError.textContent = error;
    handleError.hidden = !error;
    if (error) return;
    saveSetting("neverHide", [...settings.neverHide, handle]);
    handleInput.value = "";
  });
  handleInput.addEventListener("input", () => { handleError.hidden = true; });
  handles.addEventListener("click", event => {
    const button = event.target.closest("[data-remove-handle]");
    if (!button) return;
    saveSetting("neverHide", settings.neverHide.filter(handle => handle !== button.dataset.removeHandle));
    handleInput.focus();
  });
  undoButton.addEventListener("click", () => {
    confirmBox.hidden = false;
    renderSwitches();
    renderStatus();
    undoCancel.focus();
  });
  undoCancel.addEventListener("click", closeConfirm);
  confirmBox.addEventListener("click", event => { if (event.target === confirmBox) closeConfirm(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && !confirmBox.hidden) closeConfirm(); });
  undoYes.addEventListener("click", async () => {
    const account = viewerId;
    closeConfirm();
    try {
      await saveSetting("muteOnX", false);
      let result;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        result = await chrome.runtime.sendMessage({ kind: "undo", viewerId: account });
        if (!result?.busy) break;
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      if (result?.busy) undoMessage = "Country Mute is finishing an X request. Try again.";
      else if (result?.count === 0) undoMessage = "There are no recorded mutes to undo.";
      else undoMessage = result?.count ? "" : "Undo could not start. Try again.";
    } catch {
      undoMessage = "Undo could not start. Try again.";
    }
    await updateStatus();
  });
}

startPopup().catch(() => {});
