const DEFAULT_SETTINGS = {
  enabled: true,
  muteOnX: false,
  mode: "hide",
  picks: [],
  neverHide: []
};

const DAY = 24 * 60 * 60 * 1000;
const CACHE_AGE = 30 * DAY;
const MAX_ATTEMPTS = 3;
const UNDO_IDLE = 15_000;
const COUNTRY_KEY = "country:";
const MUTES_KEY = "mutes:";
const HANDLE = /^[a-z0-9_]{1,15}$/i;
const USER_ID = /^\d+$/;

function freshCountry(entry, now = Date.now()) {
  return typeof entry?.userId === "string" && (entry.userId === "" || USER_ID.test(entry.userId)) &&
    entry.fetchedAt + (entry.country ? CACHE_AGE : DAY) > now;
}

function isExempt(settings, handle) {
  return settings.neverHide.some(name => name.toLowerCase() === handle);
}

function readLedger(value) {
  return { entries: value?.entries ?? [], undo: value?.undo ?? null };
}
