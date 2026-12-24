import { useEffect, useRef, useState } from "react";

import { useAuth } from "contexts/AuthProviderContext";
import { glimpseSignedOutDraft, hasDraft, leaveSignedOutDraft, leftSignedOutDraft, movedDraft, noteMove, putBackDraft, rememberMove, returnToSharedNames, setFavorites, takeOverSignedOutDraft, type DraftGlimpse, type DraftOwner, type MovedDraft } from "lib/draftDashboard/draftOwner";
import { DRAFTS_PER_PERSON } from "lib/draftDashboard/draftOwnerSwitch";
import type { MockFlags } from "lib/mockDraft/flags";
import { putBackMock, signedOutMockFor, takeOverSignedOutMock } from "lib/mockDraft/storage";
import controls from "styles/Controls.module.scss";
import DraftDashboard from "./DraftDashboard";
import styles from "./DraftOwnerGate.module.scss";

/** After this long without an answer about who is signed in, the visitor may choose to go on signed out. */
const AUTH_WAIT_MS = 8000, MOCK_WAIT_MS = 1500;
type Claim = { owner: string; state: "checking" | "ask" | "open"; alsoSignedOut: boolean; /** Null when it is only a mock draft. */ glimpse: DraftGlimpse | null };

const when = (time: number) => new Date(time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** What the question says about the draft. It may be a stranger's: no names, notes or files. */
function describe(glimpse: DraftGlimpse | null) {
  if (!glimpse) return "It's a mock draft.";
  const { live, picks, savedAt } = glimpse, following = live ? "A live draft was being followed." : "";
  if (picks === null) return following || "Its details can't be read here.";
  const count = picks === 0 ? "no picks yet" : `${picks} ${picks === 1 ? "pick" : "picks"}`;
  return `${savedAt === null ? `It has ${count}.` : `It was last saved ${when(savedAt)} and has ${count}.`} ${following}`.trim();
}

/** Shows each person only their own draft. Another person, or nobody, gets a new dashboard on their own storage keys; the hidden draft stays
 * where it is until its owner is back. It is hidden in the page, not encrypted. */
export default function DraftOwnerGate({ mockFlags }: { mockFlags?: MockFlags }) {
  const { user, isLoading } = useAuth(), person = user?.id ?? null;
  if (!DRAFTS_PER_PERSON) return isLoading ? <Loading /> : <SharedDraft key={person ?? "signed-out"} person={person} mockFlags={mockFlags} />;
  return <OwnDraft owner={person} isLoading={isLoading} mockFlags={mockFlags} />;
}
const Loading = () => <div role="status" aria-live="polite">Loading draft dashboard…</div>;

/** The switch is off: one draft for the browser, as it was. */
function SharedDraft({ person, mockFlags }: { person: DraftOwner; mockFlags?: MockFlags }) {
  const [reopen] = useState(() => person !== null && returnToSharedNames(person));
  return <DraftDashboard mockFlags={mockFlags} reopen={reopen} />;
}

function OwnDraft({ owner, isLoading, mockFlags }: { owner: DraftOwner; isLoading: boolean; mockFlags?: MockFlags }) {
  const [waited, setWaited] = useState(false), [signedOutByChoice, setSignedOutByChoice] = useState(false), [claim, setClaim] = useState<Claim | null>(null), [problem, setProblem] = useState<string | null>(null);
  const [offered, setOffered] = useState(false), [returning, setReturning] = useState<MovedDraft | null>(null), [returned, setReturned] = useState<string | null>(null);
  const seen = useRef(new Set<DraftOwner>()), unsaved = useRef(new Map<DraftOwner, string>()), heading = useRef<HTMLHeadingElement>(null), wasPutBack = useRef({ current: false });

  useEffect(() => {
    if (!isLoading) return;
    const timer = setTimeout(() => setWaited(true), AUTH_WAIT_MS);
    return () => clearTimeout(timer);
  }, [isLoading]);

  // Is there something from when nobody was signed in, and if so, may it be offered?
  useEffect(() => {
    setOffered(!!movedDraft(owner)); setReturned(null);
    if (!owner) { setClaim(null); return; }
    let current = true;
    const own = hasDraft(owner) || unsaved.current.has(owner), draft = hasDraft(null) || unsaved.current.has(null), left = leftSignedOutDraft(owner);
    const open = { owner, state: "open", alsoSignedOut: own && draft && !left, glimpse: null } as const;
    setProblem(null);
    if (own || left) { setClaim(open); return; }
    if (draft) { setClaim({ owner, state: "ask", alsoSignedOut: false, glimpse: glimpseSignedOutDraft() }); return; }
    setClaim({ owner, state: "checking", alsoSignedOut: false, glimpse: null });
    void Promise.race([signedOutMockFor(owner), new Promise<boolean>(done => setTimeout(() => done(false), MOCK_WAIT_MS))])
      .then(mock => { if (current) setClaim({ ...open, state: mock ? "ask" : "open" }); });
    return () => { current = false; };
  }, [owner]);

  // Signing out, or somebody else, ends the offer to put a draft back.
  useEffect(() => { if (!isLoading && !movedDraft(owner)) rememberMove(null); }, [owner, isLoading]);

  const asking = claim?.owner === owner && claim.state === "ask";
  useEffect(() => { if (asking) heading.current?.focus(); }, [asking]);

  const take = () => {
    if (!owner) return;
    // Another tab may have asked too, and the person may have drafted on there: that draft is newer than this one, so it is never replaced.
    if (hasDraft(owner)) { seen.current.add(owner); setProblem(null); setClaim({ owner, state: "open", alsoSignedOut: hasDraft(null), glimpse: null }); return; }
    const move = noteMove(owner);
    if (hasDraft(null) && !takeOverSignedOutDraft(owner)) {
      setProblem("There isn't enough room in this browser to move the draft, so it stayed where it was and nothing was lost. Free some space and try again, or open your own draft.");
      return;
    }
    const held = unsaved.current.get(null);
    if (held) { unsaved.current.delete(null); unsaved.current.set(owner, held); }
    // A mock draft has its own database. Nobody waits for it: if it can't move, it stays the signed-out one.
    void takeOverSignedOutMock(owner).then(moved => { const now = movedDraft(owner); if (moved && now) rememberMove({ ...now, mock: true }); });
    rememberMove(move && { ...move, draft: move.draft || !!held });
    setOffered(!!movedDraft(owner));
    seen.current.add(owner);
    setProblem(null);
    setClaim({ owner, state: "open", alsoSignedOut: false, glimpse: null });
  };
  const leave = () => { if (owner) { leaveSignedOutDraft(owner); setProblem(null); setClaim({ owner, state: "open", alsoSignedOut: false, glimpse: null }); } };

  const putBack = () => {
    if (hasDraft(null) || unsaved.current.has(null)) { setProblem("It can't be put back: there's a newer signed-out draft on this computer now."); return; }
    setProblem(null);
    setReturning(movedDraft(owner));
  };
  // The dashboard is closed by now, so its last save is in and nothing is written under the person's names after the move.
  useEffect(() => {
    if (!returning) return;
    const person = returning.owner;
    if (returning.draft && !putBackDraft(returning)) { setProblem("There isn't enough room in this browser to put the draft back, so nothing was changed."); setReturning(null); return; }
    const held = returning.draft ? unsaved.current.get(person) : undefined;
    if (held) { unsaved.current.delete(person); unsaved.current.set(null, setFavorites(held, returning.favorites)); }
    wasPutBack.current.current = true; wasPutBack.current = { current: false }; // The next dashboard gets its own mark.
    leaveSignedOutDraft(person); rememberMove(null); seen.current.delete(person); setOffered(false);
    void Promise.race([returning.mock ? putBackMock(person) : true, new Promise<null>(done => setTimeout(() => done(null), MOCK_WAIT_MS))]).then(moved => {
      setReturned(`The draft was put back. Sign out to open it.${moved ? "" : moved === null ? " The mock draft didn't answer in time, so it may still be in your account." : " The mock draft couldn't move, so it's still in your account."}`);
      setReturning(null);
    });
  }, [returning]);

  if (returning) return <Loading />;
  if (!owner && isLoading && !signedOutByChoice) return waited ? <main className={styles.question}>
    <h1>Still checking who&apos;s signed in</h1>
    <p role="status">Sign-in hasn&apos;t answered yet, so no draft is open. We&apos;ll keep trying. You can also go on signed out. Picks you make then are saved on this computer, and we&apos;ll ask about them once you&apos;re signed in.</p>
    <div className={`${controls.scope} ${styles.answers}`}><button type="button" onClick={() => setSignedOutByChoice(true)}>Continue signed out</button></div>
  </main> : <Loading />;
  if (owner && (claim?.owner !== owner || claim.state === "checking")) return <Loading />;
  if (asking) return <main className={styles.question}>
    <h1 ref={heading} tabIndex={-1}>Is this your draft?</h1>
    <p>There&apos;s a draft on this computer from when nobody was signed in. {describe(claim.glimpse)}</p>
    <p>If it&apos;s yours, it moves to your account on this computer. If not, it stays for whoever made it.</p>
    {problem && <p role="alert" className={styles.problem}>{problem}</p>}
    <div className={`${controls.scope} ${styles.answers}`}><button type="button" onClick={take}>Yes, it&apos;s mine</button><button type="button" onClick={leave}>No, open my own</button></div>
  </main>;
  const reopen = seen.current.has(owner);
  return <>
    {owner && claim?.alsoSignedOut && <p role="status" className={styles.note}>A draft made while nobody was signed in is also on this computer. Sign out to open it.</p>}
    {offered && <div className={`${controls.scope} ${styles.answers} ${styles.offer}`}>
      <span role="status">This draft moved to your account. Not yours? Anything added since goes back with it, except new favorites, which aren&apos;t kept.</span>
      <button type="button" onClick={putBack}>Put it back</button><button type="button" onClick={() => { rememberMove(null); setProblem(null); setOffered(false); }}>Close</button>
      {problem && <span role="alert" className={styles.problem}>{problem}</span>}
    </div>}
    {returned && <p role="status" className={styles.note}>{returned}</p>}
    <DraftDashboard key={owner ?? "signed-out"} owner={owner} mockFlags={mockFlags} reopen={reopen} putBack={wasPutBack.current} unsaved={unsaved.current.get(owner) ?? null}
      onUnsaved={snapshot => { if (snapshot === null) unsaved.current.delete(owner); else unsaved.current.set(owner, snapshot); }} />
    <Seen owner={owner} onSeen={person => seen.current.add(person)} />
  </>;
}
/** Remembers, after the dashboard is up, that this person's draft has been open on this page. */
function Seen({ owner, onSeen }: { owner: DraftOwner; onSeen: (owner: DraftOwner) => void }) {
  useEffect(() => { onSeen(owner); }, [owner, onSeen]);
  return null;
}
