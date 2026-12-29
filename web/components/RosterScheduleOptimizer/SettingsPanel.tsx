import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import styles from "./SettingsPanel.module.scss";

export type SettingRow = {
  id: string; group: string; name: string;
  /** Other words a manager may look for. */ words?: string;
  /** What is set now, in a few words. */ value?: ReactNode;
  /** An answer is missing. */ ask?: boolean;
  body: ReactNode };
type Props = { open: boolean; onClose: () => void;
  /** The button that opened it; it gets the focus back. */ opener: RefObject<HTMLElement>;
  rows: SettingRow[]; groups: ReadonlyArray<readonly [id: string, title: string]>;
  /** The setting unfolded now. */ shown: string | null; onShow: (id: string | null) => void;
  /** What must not disappear behind the panel: a plan that can't be stored, two versions of one. */ notice?: ReactNode };

/** All settings in one panel over the page (TJ, Dec 28, 2026: "a pop-out, and click-away modal"; "Preserve the undimmed week
 * view"). The backdrop catches the press and shows nothing: beside the panel the week looks exactly as before. Closing it by the button, by
 * Escape or by a press beside it is the same: the field in use is left first, so what was typed counts, and nothing beneath is
 * pressed. A native modal dialog, so the page behind can be neither pressed nor reached by keyboard, and the browser's own
 * lists and date pickers work in it. Its fields stay in the page while it is closed. */
export default function SettingsPanel({ open, onClose, opener, rows, groups, shown, onShow, notice }: Props) {
  const dialog = useRef<HTMLDialogElement>(null), beside = useRef(false), wasOpen = useRef(false), base = useId();
  const [query, setQuery] = useState("");
  useEffect(() => {
    const node = dialog.current;
    if (!node || open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) { beside.current = false; node.showModal(); return; }
    node.close(); setQuery(""); opener.current?.focus({ preventScroll: true });
  }, [open, opener]);
  const close = () => {
    const field = document.activeElement;
    if (field instanceof HTMLElement && dialog.current?.contains(field)) field.blur();
    onClose();
  };
  /** The dialog's backdrop answers as the dialog itself, so only the place of the press tells them apart. */
  const isBeside = (event: { clientX: number; clientY: number; target: EventTarget }) => {
    const box = dialog.current?.getBoundingClientRect();
    return !!box && event.target === dialog.current && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom);
  };
  /** The page beneath is asleep, so a wheel beside the panel reaches only the page as a whole. Where that has nothing to scroll,
   * the list under the pointer gets it: the week stays readable to its end. */
  const scrollBeneath = (event: { clientX: number; clientY: number; deltaY: number; deltaMode: number; target: EventTarget }) => {
    const page = document.scrollingElement, by = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY, room = (node: Element) => by > 0 ? node.scrollHeight - node.clientHeight - node.scrollTop > 1 : by < 0 && node.scrollTop > 0;
    if (!isBeside(event) || page && page.scrollHeight > page.clientHeight + 1) return;
    const beneath = [...document.body.querySelectorAll("*")].filter(node => { if (!room(node) || dialog.current?.contains(node)) return false; const area = node.getBoundingClientRect();
      return event.clientX >= area.left && event.clientX <= area.right && event.clientY >= area.top && event.clientY <= area.bottom && /auto|scroll/.test(getComputedStyle(node).overflowY); }).at(-1);
    if (beneath) beneath.scrollTop += by;
  };
  const wanted = query.trim().toLowerCase(), hits = wanted ? rows.filter(row => `${row.name} ${row.words ?? ""}`.toLowerCase().includes(wanted)) : rows, only = wanted && hits.length === 1 ? hits[0].id : null;
  return <dialog ref={dialog} className={styles.panel} aria-labelledby={`${base}-title`}
    onPointerDown={event => { beside.current = isBeside(event); }} onWheel={scrollBeneath}
    // It closes on the click that ends the press, never on the press: by then nothing is left of it that could reach the page.
    onClick={event => { const whole = beside.current && isBeside(event); beside.current = false; if (whole) close(); }}
    onCancel={event => { if (event.target !== dialog.current) return; event.preventDefault(); close(); }}
    // Closed by the browser itself: the page has to hear of it. After the panel's own way, or once it is open again, there is nothing to say.
    onClose={() => { if (wasOpen.current && !dialog.current?.open) close(); }}>
    <div className={styles.head}>
      <div className={styles.title}><h2 id={`${base}-title`}>Settings</h2><button type="button" aria-label="Close settings" onClick={close}>Close</button></div>
      {open && notice}
      <input type="search" aria-label="Find a setting" placeholder="Find a setting, like adds or goalie" value={query} onChange={event => setQuery(event.target.value)} />
    </div>
    {groups.map(([id, title]) => <section key={id} className={styles.group} hidden={!hits.some(row => row.group === id)}>
      <h3>{title}</h3>
      {rows.filter(row => row.group === id).map(row => { const unfolded = shown === row.id || only === row.id, body = `${base}-${row.id}`; return <div key={row.id} hidden={!hits.includes(row)}>
        <button type="button" className={styles.row} data-setting={row.id} aria-expanded={unfolded} aria-controls={body} onClick={() => onShow(shown === row.id ? null : row.id)}>
          <span>{row.name}</span><span className={styles.value} data-ask={row.ask || undefined}>{row.ask ? "Needs an answer" : row.value}</span></button>
        <div id={body} className={styles.body} data-setting-body={row.id} hidden={!unfolded}>{row.body}</div>
      </div>; })}
    </section>)}
    {wanted && !hits.length && <p role="status" className={styles.none}>No setting found for “{query.trim()}”. Try another word, like “adds” or “goalie”.</p>}
  </dialog>;
}
