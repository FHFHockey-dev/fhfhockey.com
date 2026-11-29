import { withGoalieWriter } from "./goalieWriterConnection";

type Starter = {
  p_expected_review: unknown;
  p_card: unknown;
  p_players: unknown[];
};
type Ordinary = Starter & { p_expected_existing: unknown; p_review_assignments: unknown[] };

type Action = "inserted" | "updated" | "unchanged" | "duplicate_original" | "protected_existing" | "protected_review";
type Outcome = { itemId: string | null; action: Action; assignmentsSynced?: number };

async function executeWrite(sql: string, fields: unknown[]): Promise<Outcome> {
  try {
    return await withGoalieWriter("automatic", async client => {
      const result = await client.query<{ outcome: Outcome }>(sql, fields.map(value => JSON.stringify(value)));
      const outcome = result.rows[0]?.outcome;
      if (!outcome?.action) throw new Error("Automatic News writer returned no outcome.");
      return outcome;
    });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === "42883" || code === "3F000") return { itemId: null, action: "protected_review" };
    throw error;
  }
}

export function writeStarterNews(input: Starter) {
  return executeWrite(
    "select fhfh_goalie_epoch_v1.write_starter($1::jsonb, $2::jsonb, $3::jsonb) as outcome",
    [input.p_expected_review, input.p_card, input.p_players],
  );
}

export function writeOrdinaryNews(input: Ordinary) {
  return executeWrite(
    "select fhfh_goalie_epoch_v1.write_ordinary($1::jsonb, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb) as outcome",
    [input.p_expected_review, input.p_expected_existing, input.p_card, input.p_players, input.p_review_assignments],
  );
}
