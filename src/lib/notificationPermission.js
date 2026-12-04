// Whether Recastle may show the system's notifications, from `ask()`, which resolves to
// whether the user's let it: can_notify in notify.rs, which on macOS asks them the first
// time. A yes is kept. A no is asked again the next time, as they may have turned
// notifications on in System Settings since, which macOS answers at once, without asking
// them again. While they're still to answer, every notification but the one that asked
// is let go, rather than kept waiting to show all at once when they answer, perhaps much
// later, and perhaps never.

/**
 * Returns `may()`, which resolves to "allowed", "asked" (allowed, but it asked first, and
 * may have waited on the user's answer), or null where it's not.
 */
export function notificationPermission(ask) {
  let allowed = false;
  let asking = false;
  return async function may() {
    if (allowed) return "allowed";
    if (asking) return null;
    asking = true;
    try {
      allowed = (await ask()) === true;
    } catch {
      allowed = false;
    } finally {
      asking = false;
    }
    return allowed ? "asked" : null;
  };
}
