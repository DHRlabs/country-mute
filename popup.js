const $ = selector => document.querySelector(selector);
const master = $("[data-master]");
const body = $("[data-body]");
const mute = $("[data-mute]");
const chips = $("[data-chips]");
const list = $("[data-list]");
const search = $("[data-search]");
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
const places = [
  ...Object.keys(REGION_COUNTRIES).map(name => ({ name, group: "Regions" })),
  ...COUNTRIES.map(name => ({ name, group: "Countries" }))
];
const TICK_ICON = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const REMOVE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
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

function renderList() {
  const query = foldPlace(search.value);
  const options = document.createDocumentFragment();
  let group;
  for (const [index, place] of places.entries()) {
    if (!foldPlace(place.name).includes(query)) continue;
    if (group !== place.group) {
      group = place.group;
      options.append(node("div", "grp", group));
    }
    const label = node("label", "opt");
    const box = node("input");
    box.type = "checkbox";
    box.dataset.pick = index;
    box.checked = settings.picks.includes(place.name);
    const tick = node("span", "tick");
    tick.setAttribute("aria-hidden", "true");
    tick.innerHTML = TICK_ICON;
    label.append(node("span", "opt-name", place.name), box, tick);
    options.append(label);
  }
  list.hidden = !options.childNodes.length;
  $("[data-noresults]").hidden = !list.hidden;
  list.replaceChildren(options);
}

function renderChips() {
  const items = settings.picks.map(place => {
    const chip = node("span", "chip");
    const name = node("span", "chip-name", place);
    name.title = place;
    const remove = node("button", "chip-x");
    remove.type = "button";
    remove.dataset.remove = place;
    remove.setAttribute("aria-label", "Remove " + place);
    remove.innerHTML = REMOVE_ICON;
    chip.append(name, remove);
    return chip;
  });
  chips.replaceChildren(...items);
  $("[data-chips-empty]").hidden = items.length > 0;
  $("[data-chips-label]").hidden = items.length === 0;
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
    renderChips();
    for (const box of list.querySelectorAll("[data-pick]")) box.checked = settings.picks.includes(places[box.dataset.pick].name);
  } else if (key === "neverHide") renderHandles();
  else renderSwitches();
}

async function saveSetting(key, value) {
  await chrome.storage.local.set({ [key]: value });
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
  settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  renderSwitches();
  renderList();
  renderChips();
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
  search.addEventListener("input", renderList);
  list.addEventListener("change", event => {
    const box = event.target;
    const place = places[box.dataset.pick]?.name;
    if (!place) return;
    const next = settings.picks.filter(name => name !== place);
    if (box.checked) next.push(place);
    saveSetting("picks", next);
  });
  chips.addEventListener("click", event => {
    const button = event.target.closest("[data-remove]");
    if (!button) return;
    saveSetting("picks", settings.picks.filter(name => name !== button.dataset.remove));
    const box = Array.from(list.querySelectorAll("[data-pick]"))
      .find(box => places[box.dataset.pick].name === button.dataset.remove);
    (box ?? search).focus();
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
      const result = await chrome.runtime.sendMessage({ kind: "undo", viewerId: account });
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
