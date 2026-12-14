"use client";

import { useRef, useState, type FormEvent } from "react";
import { applySeasonReport, previewSeasonReport, REPORT_BYTE_LIMIT, type SeasonReport, type SeasonReportBasis } from "lib/frontOffice/seasonImport";
import type { OfficeContext, OfficeData } from "lib/frontOffice/types";

const showDevDiagnostics = process.env.NODE_ENV !== "production";

type Props = { context: OfficeContext; onEvidence: (next: OfficeData["evidence"]) => void };
type Preview = { report: SeasonReport; text: string; basis: SeasonReportBasis; fileName: string };
export default function SeasonEvidenceImport({ context, onEvidence }: Props) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false), [message, setMessage] = useState(""), [error, setError] = useState("");
  const generation = useRef(0);
  const reportInput = useRef<HTMLInputElement>(null);
  function reset() {
    generation.current++;
    setPreview(null); setConfirmed(false); setMessage(""); setError("");
  }
  async function read(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    reset();
    const token = generation.current;
    const form = new FormData(event.currentTarget);
    const file = reportInput.current?.files?.[0];
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const basis = { source: field("source"), season: field("season"), from: field("from"), through: field("through") };
    try {
      if (!file || !file.size || file.size > REPORT_BYTE_LIMIT) throw new Error("Choose a CSV or TSV report between 1 byte and 1 MB.");
      const text = await file.text();
      if (token !== generation.current) return;
      setPreview({ report: previewSeasonReport(context, text, basis), text, basis, fileName: file.name });
    } catch (e) {
      if (token === generation.current) setError(e instanceof Error ? e.message : "The report could not be read.");
    }
  }
  function apply() {
    if (!preview || !confirmed) return;
    try {
      const current = previewSeasonReport(context, preview.text, preview.basis);
      if (JSON.stringify(current) !== JSON.stringify(preview.report)) {
        setPreview({ ...preview, report: current }); setConfirmed(false);
        throw new Error("The workspace changed. Review the updated matches before importing.");
      }
      onEvidence(applySeasonReport(context.evidence, current));
      reset();
      setMessage(`Imported season totals for ${current.matches.length} player${current.matches.length === 1 ? "" : "s"}.`);
    } catch (e) { setError(e instanceof Error ? e.message : "The report could not be applied."); }
  }
  return <details><summary>Import a season totals report</summary>
    <p>Choose a regular-season CSV or TSV export with one row per player. The file is read on this device. Use the first and last dates covered by the source report.</p>
    <form onChange={reset} onSubmit={read}>
      <label>Season report file<input ref={reportInput} name="report" type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" required /></label>
      <label>Report source and edition<input name="source" maxLength={120} required placeholder="Publisher and report edition" /></label>
      <label>Report NHL season<input name="season" required placeholder="2026–27" /></label>
      <label>Report coverage start<input name="from" type="date" required /></label>
      <label>Report coverage through<input name="through" type="date" required /></label>
      <p>Include Player or Office ID, GP and counting totals such as G, A, PPP, SOG, HIT, BLK, W, SV and SA. Team helps identify namesakes. Goalie ratios use raw saves, shots against, goals against and minutes.</p>
      <button type="submit">Preview season report</button>
    </form>
    {preview && <section aria-label="Season report preview">
      <p><strong>{preview.report.matches.length} matched player{preview.report.matches.length === 1 ? "" : "s"}</strong> from {preview.report.rowCount} rows in {preview.fileName}.{" "}
        {preview.basis.source} · {preview.basis.season} · {preview.basis.from} – {preview.basis.through}.</p>
      {preview.report.matches.length > 0 && <details><summary>Review matched identities and totals</summary><ul>
        {preview.report.matches.map(({ player, sample, replaces }) => <li key={player.id}><strong>{player.name}</strong> · {player.team} · {player.eligibility}{showDevDiagnostics && ` · Office ID ${player.id}`} · {sample.games} GP
          {" "}· {Object.entries(sample.stats).map(([k,v]) => `${k} ${v ?? "—"}`).join(", ")}{replaces && " · Replaces saved season sample"}</li>)}
      </ul></details>}
      {preview.report.skipped.length > 0 && <details><summary>{preview.report.skipped.length} skipped rows</summary><ul>
        {preview.report.skipped.slice(0, 25).map(issue => <li key={issue}>{issue}</li>)}</ul>
        {preview.report.skipped.length > 25 && <p>Showing the first 25 skipped rows.</p>}</details>}
      {!!preview.report.ignoredColumns.length && <p>Unused columns · {preview.report.ignoredColumns.join(", ")}</p>}
      {!!preview.report.matches.length && <>
        <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I reviewed the matched identities, season, dates and whole-season totals. Replace each matched player’s saved season sample with the displayed columns.</label>
        <button type="button" disabled={!confirmed} onClick={apply}>Import matched season totals</button>
      </>}
    </section>}
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
  </details>;
}
