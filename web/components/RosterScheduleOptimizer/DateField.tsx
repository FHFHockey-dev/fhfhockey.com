import { useRef, useState } from "react";

const whole = (date: string) => /^2[01]\d\d-\d\d-\d\d$/.test(date);

/** A date picked from the calendar counts at once. A typed one counts on Enter or on leaving the field, because the browser
 * reports every half-typed step (month 1 on the way to 12, year 0002 on the way to 2026). A half date changes nothing.
 * The calendar's own Clear still empties the field. */
export default function DateField({ label, value, pick }: { label: string; value: string; pick: (date: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null), typing = useRef(false);
  const done = () => {
    typing.current = false;
    if (draft === null) return;
    setDraft(null);
    if (whole(draft) && draft !== value) pick(draft);
  };
  return <label>{label}<input type="date" value={draft ?? value} onPointerDown={() => { typing.current = false; }}
    onKeyDown={event => { if (event.key === "Enter") done(); else if (event.key !== "Tab") typing.current = true; }}
    onChange={event => {
      const date = event.target.value;
      if (typing.current) setDraft(date); else { setDraft(null); pick(date); }
    }} onBlur={done} /></label>;
}
