# Country Mute for X

Country Mute uses X's **Account based in** value to tag authors and hide or blur posts on the home timeline, in replies, and in search. Pick countries or regions in the popup, then choose Hide or Blur for all picks. Click **Show post** to reveal a blurred post. Country Mute protects your own account, accounts you follow, and handles on the Never hide list.

## Install in Chrome or Brave

1. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the Country Mute folder containing `manifest.json`.
4. Refresh your signed-in X tab and open Country Mute from the browser toolbar.

## Phone filtering

**Also mute on X** is off by default. When enabled, Country Mute checks whether an account is already muted and adds eligible mutes to your X account, one at a time. The phone app only receives mutes for matching accounts already seen on the web. Keep a signed-in X tab open while queued work runs.

**Undo all mutes** turns off automatic muting and reverses recorded mutes for the signed-in account. Keep a signed-in X tab open until undo completes. If undo cannot reverse a mute, the record stays available for another attempt. Manual mutes stay on X.

## Permissions

| Permission | Why it is needed |
| --- | --- |
| Storage | Saves settings, cached locations, rate-limit timing, and undo records in this browser. |
| X and Twitter site access | Finds authors, displays tags, filters posts, and uses the session in the open X tab. |

Country Mute has no servers, analytics, or tracking. The X tab reads public X web modules to discover its account queries. The popup status line shows why Country Mute paused and when it resumes. Refresh open X tabs after updating the unpacked extension.

**Limits**

- X can change its web API or omit an account's location or identity.
- An account stays visible, and is never muted, until X's own responses show that you do not follow it and have not muted it.
- Country Mute learns your follows and mutes from X's responses and from follows and mutes you make in the open tab. A mute made on another device is seen only when X sends fresh data for that account.
- After a rate limit, a locked or restricted account, or a rejected session, Country Mute pauses the affected work and retries later, never charging the account that was being checked.
- X's region labels and the region list are unverified. A country pick matches that country. A region pick also covers its listed countries.
- Phone filtering covers matching accounts seen on the web while automatic muting is on.
