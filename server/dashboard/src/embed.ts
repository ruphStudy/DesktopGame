// Desktop embedding (Sprint 9A): the Electron app opens /dashboard/?embed=desktop in an
// in-app window. Same screens and APIs; desktop theme, Back to Home, operator accounts only.
export const DESKTOP_EMBED = new URLSearchParams(window.location.search).get("embed") === "desktop";

if (DESKTOP_EMBED) document.documentElement.classList.add("theme-desktop");

/** Closes the in-app dashboard window and returns to the game's home screen. */
export function backToHome(): void {
  window.close();
}
