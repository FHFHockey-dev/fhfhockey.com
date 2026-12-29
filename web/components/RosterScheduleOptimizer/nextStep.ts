import type { ReactNode } from "react";

/** What the page may need from the manager, highest first. A plan out of date comes before every question, tonight's too: everything on the page is old
 * until one press renews it, and that press must be in sight (TJ #309, #343). Only the first stands in the line on top; the rest waits behind a count. */
const ORDER = ["storage", "week_over", "two_plans", "out_of_date", "tonight", "access", "question", "chosen_move", "suggested_move"] as const;
export type StepKind = typeof ORDER[number];
export type Waiting<Content = ReactNode> = { id: string; kind: StepKind; /** The sentence with its field or button, worded where it belongs. */ content: Content;
  /** Something is wrong: screen readers hear it at once. */ alert?: boolean };
export type Note<Content = ReactNode> = { id: string; content: Content };
export type NextStep<Content = ReactNode> = {
  /** Whole and in sight whatever else waits: a plan that can't be stored, and two versions of a plan on a week that is over. */ always: Waiting<Content>[];
  line: Waiting<Content> | null; rest: Waiting<Content>[]; notes: Note<Content>[]; /** What "N more" counts. */ more: number };
/** Only of use while the week runs. */
const RUNNING: ReadonlySet<StepKind> = new Set(["tonight", "question", "out_of_date", "chosen_move", "suggested_move"]);
/** Where to go on, not something left to do: they fill the line when nothing else does. */
const MOVES: ReadonlySet<StepKind> = new Set(["chosen_move", "suggested_move"]);

export function nextStep<Content>(waiting: readonly Waiting<Content>[], notes: readonly Note<Content>[]): NextStep<Content> {
  const over = waiting.some(step => step.kind === "week_over");
  const sorted = waiting.filter(step => !over || !RUNNING.has(step.kind)).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const apart = (step: Waiting<Content>) => step.kind === "storage" || over && step.kind === "two_plans";
  const [line = null, ...others] = sorted.filter(step => !apart(step)), rest = others.filter(step => !MOVES.has(step.kind));
  return { always: sorted.filter(apart), line, rest, notes: [...notes], more: rest.length + notes.length };
}
