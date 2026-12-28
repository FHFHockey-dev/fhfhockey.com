/** A browser can refuse storage for a site: then merely touching `window.localStorage` throws, also while the page is being
 * drawn. RSO asks for it here instead. Refused storage holds nothing that can be listed, and every read and write throws, as
 * when storage starts to refuse later, so each caller treats both alike: nothing is stored, and nothing is proven stored. */
const refuse = (): never => { throw new DOMException("This browser refuses storage.", "SecurityError"); };
const REFUSED: Storage = { length: 0, key: () => null, getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse };

export function deviceStorage(): Storage { try { return window.localStorage ?? REFUSED; } catch { return REFUSED; } }
/** This tab's own storage, by the same rule. */
export function tabStorage(): Storage { try { return window.sessionStorage ?? REFUSED; } catch { return REFUSED; } }
