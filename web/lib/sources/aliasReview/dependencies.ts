import type { ReviewDependency, ReviewGuard } from "./contracts";

export class ReviewError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function reviewRpc<T>(db: any, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) {
    const conflict = ["40001", "40P01", "55P03", "23505", "PT409", "P0002"].includes(error.code);
    throw new ReviewError(
      conflict ? 409 : error.code === "42501" ? 403 : error.code === "22023" ? 400 : 503,
      conflict
        ? "The reviewed revision changed. Refresh the preview."
        : (error.message ?? "Review storage unavailable."),
    );
  }
  return data as T;
}

// Every page includes the witness for the complete filtered and projected set.
// Reject any gap or changed revision, including disappearance of the final page.
export async function readReviewRows(
  db: any,
  dependency: ReviewDependency,
): Promise<{ rows: any[]; guard: ReviewGuard }> {
  const rows: any[] = [];
  let expected: { revision: string; total: number } | undefined;
  do {
    const page = await reviewRpc<{ rows: any[]; revision: string; total: number }>(db, "alias_review_read_dependency", {
      p_dep: dependency,
      p_offset: rows.length,
      p_limit: 200,
    });
    if (
      !page ||
      !Array.isArray(page.rows) ||
      !Number.isSafeInteger(page.total) ||
      page.total < 0 ||
      !/^[0-9a-f]{64}$/.test(page.revision) ||
      (expected && (expected.total !== page.total || expected.revision !== page.revision)) ||
      (!page.rows.length && rows.length < page.total) ||
      rows.length + page.rows.length > page.total
    ) {
      throw new ReviewError(409, "Source evidence changed or a page is missing.");
    }
    expected = page;
    rows.push(...page.rows);
  } while (rows.length < expected.total);
  return { rows, guard: { ...dependency, revision: expected.revision } };
}
