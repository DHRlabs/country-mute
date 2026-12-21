const DEFAULT_SETTINGS = {
  enabled: true,
  muteOnX: false,
  mode: "hide",
  picks: [],
  neverHide: []
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CACHE_AGE = 30 * DAY;
const FOLLOWING_REFRESH = 15 * MINUTE;
const FOLLOWING_AGE = 30 * MINUTE;
const UNDO_IDLE = 15_000;
const COUNTRY_KEY = "country-id:";
const MUTES_KEY = "mutes:";
const FOLLOWING_KEY = "following:";
const FOLLOWING_DRAFT_KEY = "following-draft:";
const HANDLE = /^[a-z0-9_]{1,15}$/i;
const USER_ID = /^\d+$/;
const HOLD_REASONS = {
  rate: "X asked us to slow down",
  transient: "X did not answer",
  discovery: "Country Mute could not use X's account query",
  session: "X rejected this session or restricted the account"
};

function viewerTargetKey(viewerId, id) {
  return viewerId + ":" + id;
}

function freshCountry(entry, now = Date.now()) {
  return typeof entry?.country === "string" && entry.fetchedAt + (entry.country ? CACHE_AGE : DAY) > now;
}

function freshFollowing(entry, age = FOLLOWING_AGE, now = Date.now()) {
  return Number.isFinite(entry?.startedAt) && entry.startedAt <= now && entry.startedAt + age > now;
}

function isExempt(settings, handle) {
  return settings.neverHide.some(name => name.toLowerCase() === handle);
}

function muteConsent(settings, id, handle, now = Date.now()) {
  const entry = settings[COUNTRY_KEY + id];
  if (!settings.enabled || !settings.muteOnX || isExempt(settings, handle) ||
      !freshCountry(entry, now) || !matchesPlace(entry.country, settings.picks)) return null;
  return JSON.stringify([normalizePicks(settings.picks), settings.neverHide, entry.country]);
}

function readLedger(value) {
  return { entries: value?.entries ?? [], undo: value?.undo ?? null };
}

function clock(time) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(time);
}

// Every hold that applies now, with the work it stops.
function activeHolds(engine, now) {
  return [["Lookups", engine.holds?.lookupRate], ["Lookups", engine.holds?.lookup],
    ["Following list", engine.holds?.following], ["Mutes", engine.holds?.write],
    ["Lookups and mutes", engine.sessions?.[engine.viewerId]]].filter(([, hold]) => hold?.until > now);
}

function holdText(holds) {
  return holds.map(([label, hold]) => label + " paused: " + HOLD_REASONS[hold.kind] + ", resumes " + clock(hold.until) + ".").join(" ");
}
