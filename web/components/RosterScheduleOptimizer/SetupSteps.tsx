import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import styles from "./SetupSteps.module.scss";

export type SetupStep = {
  id: string;
  label: string;
  done: boolean;
  /** The exact thing to do next, or what is already in place. */
  status: string;
  action?: { label: string; onSelect?: () => void; href?: string; disabled?: boolean };
};

/** The command bar's step row (TJ 2026-12-06): one numbered circle per setup step, in order. The first step not done is
 * the current one; each circle opens a small panel with what to do and one button that goes there. */
export default function SetupSteps({ steps }: { steps: SetupStep[] }) {
  const [open, setOpen] = useState<string | null>(null);
  // The panel is placed against the viewport, under its step, so a scrolling container (the Planner Setup tab) never
  // clips it and it stays on screen at 390px (TJ 2026-12-19 layout).
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const baseId = useId();
  const current = steps.findIndex(step => !step.done);

  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(null);
      list.current?.querySelector<HTMLButtonElement>(`button[data-step="${open}"]`)?.focus();
    };
    const outside = (event: PointerEvent) => { if (!list.current?.contains(event.target as Node)) setOpen(null); };
    // Only a scroll that moves the steps themselves closes the panel (its position is fixed to where the step was).
    const away = (event: Event) => { if (event.type === "resize" || (event.target instanceof Node && event.target.contains(list.current))) setOpen(null); };
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => { document.removeEventListener("keydown", escape); document.removeEventListener("pointerdown", outside); window.removeEventListener("scroll", away, true); window.removeEventListener("resize", away); };
  }, [open]);

  return <nav className={styles.steps} aria-label="Setup steps">
    <ol ref={list}>
      {steps.map((step, index) => {
        const state = step.done ? "done" : index === current ? "current" : "todo";
        const panel = `${baseId}-${step.id}`;
        const title = `Step ${index + 1} of ${steps.length}: ${step.label}`;
        return <li key={step.id} data-state={state}>
          <span className={styles.item}>
            <button type="button" className={styles.trigger} data-step={step.id} aria-label={`${step.label}, ${step.done ? "done" : "to do"}`} aria-expanded={open === step.id} aria-controls={open === step.id ? panel : undefined}
              aria-current={index === current ? "step" : undefined} onClick={event => {
                const box = event.currentTarget.getBoundingClientRect(), width = Math.min(300, window.innerWidth - 24);
                setAnchor({ top: box.bottom + 4, left: Math.max(8, Math.min(box.left, window.innerWidth - 8 - width)) });
                setOpen(value => value === step.id ? null : step.id);
              }}>
              <span className={styles.dot} aria-hidden="true">{step.done ? "✓" : index + 1}</span>
              <span className={styles.label}>{step.label}</span>
            </button>
            {open === step.id && <span id={panel} className={styles.panel} role="group" aria-label={title} style={anchor ? { position: "fixed", top: anchor.top, left: anchor.left, right: "auto" } : undefined}>
              <strong>{title}</strong>
              <span>{step.status}</span>
              {step.action && (step.action.href
                ? <Link href={step.action.href} onClick={() => setOpen(null)}>{step.action.label}</Link>
                : <button type="button" disabled={step.action.disabled} onClick={() => { setOpen(null); step.action?.onSelect?.(); }}>{step.action.label}</button>)}
            </span>}
          </span>
        </li>;
      })}
    </ol>
  </nav>;
}
