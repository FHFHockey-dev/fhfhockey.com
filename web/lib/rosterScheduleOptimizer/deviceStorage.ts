/** A browser can refuse storage for a site: then merely touching `window.localStorage` throws, also while the page is being
 * drawn. RSO asks for it here instead. Refused storage holds nothing that can be listed, and every read and write throws, as
 * when storage starts to refuse later, so each caller treats both alike: nothing is stored, and nothing is proven stored. */
const refuse = (): never => { throw new DOMException("This browser refuses storage.", "SecurityError"); };
const REFUSED: Storage = { length: 0, key: () => null, getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse };

export function deviceStorage(): Storage { try { return window.localStorage ?? REFUSED; } catch { return REFUSED; } }
/** What the manager can do about it (TJ, Dec 28, 2026). `then`: how to try again once there is room; `first`: what full storage
 * says before that. A browser that refuses needs a setting instead, and in Chromium an open page then needs a reload. */
export const storageAdvice = (then: string, first = "") => deviceStorage() === REFUSED
  ? "Your edits are only in this tab. Allow this site to save data in your browser settings, then try saving again. If a reload is required, record your edits first. Reloading will discard unsaved changes."
  : `${first}Free up browser storage, then ${then}.`;
/** This tab's own storage, by the same rule. */
export function tabStorage(): Storage { try { return window.sessionStorage ?? REFUSED; } catch { return REFUSED; } }
