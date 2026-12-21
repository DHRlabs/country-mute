# Country Mute for X

Country Mute uses X's **Account based in** value to tag authors as you scroll and hide or blur posts on the home timeline, in replies, and in search. Pick individual countries from Quick picks or select whole regions and uncheck individual countries in the popup, then choose Hide or Blur for all picks. Click **Show post** to reveal a blurred post. Country Mute never hides or mutes your own account, an account X says you follow, or a handle on the Never hide list.

## Install in Chrome or Brave

1. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the Country Mute folder containing `manifest.json`.
4. Refresh your signed-in X tab and open Country Mute from the browser toolbar.

## Phone filtering

**Also mute on X** is off by default. When enabled, Country Mute asks X about each matching account right before muting it, and mutes only an account you do not follow and have not muted. It adds mutes one at a time, at most one every 30 seconds and 60 an hour. The phone app only receives mutes for matching accounts already seen on the web. Keep a signed-in X tab at x.com open while queued work runs.

**Undo all mutes** turns off automatic muting and reverses recorded mutes for the signed-in account. Keep a signed-in X tab open until undo completes. If undo cannot reverse a mute, the record stays available for another attempt. Mutes you made by hand stay on X, except an account Country Mute also muted (see Limits).

## Permissions

| Permission | Why it is needed |
| --- | --- |
| Storage | Saves settings, cached locations, rate-limit timing, and undo records in this browser. |
| X and Twitter site access | Finds authors, displays tags, filters posts, and uses the session in the open X tab. |

Country Mute has no servers, analytics, or tracking. The X tab reads public X web modules to discover its account queries. The popup status line shows every pause and when it resumes. Refresh open X tabs after updating the unpacked extension.

**Limits**

- X can change its web API or omit an account's location or identity.
- Hiding or blurring needs a match with a picked place and the signed-in account's completed following list. Country Mute starts a refresh after 15 minutes when the feed is open. After 30 minutes from the start of the last completed list, posts become visible until a fresh list is ready.
- Muting is decided by a fresh lookup, not by that list. Right before each mute, one X lookup must show the same account, not followed, not muted. Any other answer or error skips the mute.
- If X applies a mute but the reply is lost, for example when the tab closes, Country Mute does not record it and Undo cannot reverse it. Unmute that account on X.
- Undo unmutes every account Country Mute recorded. If you muted one of those accounts again by hand after Country Mute did, Undo still unmutes it.
- Lookups run quickly as you scroll (prioritizing posts on screen) and pause automatically until X's reset time whenever X reports a rate limit. Mutes stay paced at one every 30 seconds and 60 an hour.
- Lookups and mutes run from x.com tabs only. A twitter.com tab filters from saved locations and sends no requests.
- Rate limits pause only the affected work until X's reset time. A rejected or locked session stops that account's work with a growing wait. An account that fails three times in 24 hours is skipped for 24 hours, for mutes and Undo alike.
- X's region labels and the region list are unverified. A picked country matches that country. When every country in a region is picked, X's region-level label also matches.
- Phone filtering covers matching accounts seen on the web while automatic muting is on.
