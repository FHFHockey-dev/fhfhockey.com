import { useId, useState } from "react";
import styles from "styles/Rankings.module.scss";

/** Presentation only: callers supply already loaded, qualified row evidence. */
export default function RowMetricDetails({ name, lines }: { name: string; lines: string[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className={styles.rowMetricDetails}>
    <button type="button" aria-label={`Explain ${name}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      {open ? "Hide details" : "Explain"}
    </button>
    {open ? <section id={id} role="region" aria-label={`Explanation for ${name}`}>
      {lines.map((line, index) => <div key={index}>{line}</div>)}
    </section> : null}
  </div>;
}
