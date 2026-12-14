import styles from "./DateRange.module.scss";

const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const monthDay = (iso: string) => new Date(iso + "T12:00:00Z")
  .toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "Mar 8 – 14" within one month, "Mar 29 – Apr 4" across two; anything that is not a day stays as written. */
export function shortRange(from: string, through: string) {
  if (!isDay(from) || !isDay(through)) return `${from} – ${through}`;
  return from.slice(0, 7) === through.slice(0, 7)
    ? `${monthDay(from)} – ${Number(through.slice(8))}` : `${monthDay(from)} – ${monthDay(through)}`;
}

/** ISO dates on wide screens, a short range on phones. The hidden form is display: none, so only one is read out. */
export default function DateRange({ from, through }: { from: string; through: string }) {
  return <span>
    <span className={styles.iso}><time dateTime={from}>{from}</time> – <time dateTime={through}>{through}</time></span>
    <span className={styles.short}>{shortRange(from, through)}</span>
  </span>;
}
