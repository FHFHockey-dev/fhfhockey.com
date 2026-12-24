import { ENGINE_VERSION, sessionSchema, type MockSession } from "./contracts";

type Stored = { session: MockSession | null; owner: string; touched: number };
export type Contribution = Pick<
  MockSession,
  | "id"
  | "contributor"
  | "config"
  | "engineVersion"
  | "researchVersion"
  | "picks"
  | "status"
  | "withdrawn"
>;
/** One mock draft per person; nobody signed in keeps the plain name. */
const keyFor = (person: string | null) => person ? `active:user:${person}` : "active";
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("fhfh-mock-draft", 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("sessions"))
        request.result.createObjectStore("sessions");
      if (!request.result.objectStoreNames.contains("outbox"))
        request.result.createObjectStore("outbox");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function storedSession(person: string | null = null): Promise<MockSession | null> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const request = db
        .transaction("sessions")
        .objectStore("sessions")
        .get(keyFor(person));
      request.onsuccess = () => {
        try {
          const raw = (request.result as Stored | undefined)?.session;
          if (
            raw &&
            (raw.version !== 1 || raw.engineVersion !== ENGINE_VERSION)
          )
            throw new Error(
              "This saved mock uses an older engine. Start a new mock.",
            );
          const session = raw ? sessionSchema.parse(raw) : null;
          if (
            session &&
            (session.config.userSeat >= session.config.teamCount ||
              session.config.bots.length !== session.config.teamCount ||
              new Set(session.picks.map((p) => p.playerId)).size !==
                session.picks.length ||
              session.picks.some(
                (p, i) =>
                  p.pick !== i + 1 ||
                  !session.players.some((v) => v.id === p.playerId),
              ))
          )
            throw new Error(
              "The saved mock is invalid. Take control and start a new mock.",
            );
          resolve(
            session
              ? {
                  ...session,
                  status: session.status === "complete" ? "complete" : "paused",
                }
              : null,
          );
        } catch {
          reject(
            new Error(
              "The saved mock cannot be restored with this engine. Take control and start a new mock.",
            ),
          );
        }
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}
/** The owner check and write share a transaction, including explicit takeover. */
export async function writeSession(
  owner: string,
  session: MockSession | null,
  takeover = false,
  person: string | null = null,
): Promise<boolean> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(["sessions", "outbox"], "readwrite"),
        store = tx.objectStore("sessions"),
        read = store.get(keyFor(person));
      let owned = false;
      read.onsuccess = () => {
        const current = read.result as Stored | undefined;
        if (!current || current.owner === owner || takeover) {
          store.put(
            { owner, session, touched: Date.now() } satisfies Stored,
            keyFor(person),
          );
          owned = true;
          if (
            session?.contributor &&
            (session.picks.length || session.withdrawn)
          ) {
            const {
              id,
              contributor,
              config,
              engineVersion,
              researchVersion,
              picks,
              status,
              withdrawn,
            } = session;
            tx.objectStore("outbox").put(
              {
                id,
                contributor,
                config,
                engineVersion,
                researchVersion,
                picks,
                status,
                withdrawn,
              } satisfies Contribution,
              id,
            );
          }
        }
      };
      tx.oncomplete = () => resolve(owned);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
const played = (stored: Stored | undefined) => !!stored?.session;
/** Is there a mock draft from when nobody was signed in, and none of this person's own? Never throws. */
export async function signedOutMockFor(person: string): Promise<boolean> {
  try {
    const db = await open();
    try {
      return await new Promise((resolve) => {
        const store = db.transaction("sessions").objectStore("sessions"), mine = store.get(keyFor(person)), left = store.get(keyFor(null));
        left.onsuccess = () => resolve(played(left.result) && !played(mine.result));
        left.onerror = mine.onerror = () => resolve(false);
      });
    } finally { db.close(); }
  } catch { return false; }
}
/** Both changes are one transaction, so it is never lost or in two places; a mock the taker has is never replaced. Answers whether it moved. */
async function moveMock(giver: string | null, taker: string | null): Promise<boolean> {
  try {
    const db = await open();
    try {
      return await new Promise((resolve) => {
        const tx = db.transaction("sessions", "readwrite"), store = tx.objectStore("sessions"), mine = store.get(keyFor(taker)), left = store.get(keyFor(giver));
        let moved = false;
        left.onsuccess = () => { if (played(left.result) && !played(mine.result)) { moved = true; store.put({ ...left.result, owner: "" }, keyFor(taker)); store.delete(keyFor(giver)); } };
        tx.oncomplete = () => resolve(moved);
        tx.onerror = tx.onabort = () => resolve(false);
      });
    } finally { db.close(); }
  } catch { return false; }
}
export const takeOverSignedOutMock = (person: string) => moveMock(null, person);
export const putBackMock = (person: string) => moveMock(person, null);
export async function pendingContributions(
  userId: string,
): Promise<Contribution[]> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const r = db.transaction("outbox").objectStore("outbox").getAll();
      r.onsuccess = () =>
        resolve(
          (r.result as Contribution[]).filter((s) => s.contributor === userId),
        );
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
export async function acknowledgeContribution(sent: Contribution) {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("outbox", "readwrite"),
        store = tx.objectStore("outbox"),
        r = store.get(sent.id);
      r.onsuccess = () => {
        if (JSON.stringify(r.result) === JSON.stringify(sent))
          store.delete(sent.id);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
