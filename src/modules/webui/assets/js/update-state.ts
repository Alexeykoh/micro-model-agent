// Shared "update available" fact for the `mma web` chrome.
//
// Leaf module (no imports): `app.ts` writes it from the host snapshot, and the
// feed card + settings row read it. Keeping it here avoids any import cycle
// between the app shell and the render modules.

export interface UpdateInfo {
  current: string;
  latest: string;
}

/**
 * Shared install-button state. The SSE `update` phase is the source of truth;
 * keeping the label here (rather than only on the DOM node) lets the feed card
 * and the settings row re-render mid-download — e.g. after an SSE reconnect —
 * without falling back to the plain "Update" label.
 */
export interface InstallUiState {
  label: string;
  disabled: boolean;
}

let info: UpdateInfo | null = null;
// The feed's update card can be dismissed without hiding the persistent footer
// chip / settings row; `showEmptyFeed()` recreates the card on state ticks, so
// the dismissal must live here, not on the DOM node.
let dismissed = false;
let installUi: InstallUiState | null = null;

export function setUpdateInfo(v: UpdateInfo | null): void {
  // A (re)discovered update re-arms the card; a dismiss of the same version
  // must survive state ticks.
  if (v && (!info || v.latest !== info.latest)) dismissed = false;
  // A new update fact (or its disappearance after a successful install, when
  // the server drops the chip) settles a stale in-flight label.
  if (!v || !info || v.latest !== info.latest) installUi = null;
  info = v;
}

export function setInstallUi(v: InstallUiState | null): void {
  installUi = v;
}

export function getInstallUi(): InstallUiState | null {
  return installUi;
}

export function getUpdateInfo(): UpdateInfo | null {
  return info;
}

/** Hides the feed update card until the next update fact arrives. */
export function dismissUpdate(): void {
  dismissed = true;
}

export function isUpdateDismissed(): boolean {
  return dismissed;
}
