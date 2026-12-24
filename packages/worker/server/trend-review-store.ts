import { eq, sql } from "drizzle-orm";
import { qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import { err, ok, type Result } from "neverthrow";
import { nowIso } from "./clock";
import { z } from "zod";
import { parseRows, runD1, type RepositoryError } from "./d1";

/**
 * The trend families Mastodon lets a moderator review: tags, links and
 * statuses. Link publishers are reviewed on their `preview_card_providers`
 * row (`server/preview-card-provider-store.ts`).
 */
export const TrendKinds = ["Tag", "Link", "Status"] as const;
export type TrendKind = (typeof TrendKinds)[number];

const TrendReviewRow = z.object({ target: z.string(), state: z.string() });

export type TrendState = "Approved" | "Rejected";

/**
 * The review decision for one trend target: the tag name, the link URL, or the
 * status id. No row means the target is still unreviewed.
 */
export const listTrendReviews = async (
  db: D1Database,
  kind: TrendKind,
): Promise<Result<ReadonlyMap<string, TrendState>, RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      qb
        .select({ target: t.trendReviews.target, state: t.trendReviews.state })
        .from(t.trendReviews)
        .where(eq(t.trendReviews.kind, kind)),
    ).all();
    return new Map(
      parseRows(TrendReviewRow, results).flatMap(({ target, state }): [string, TrendState][] =>
        state === "Approved" || state === "Rejected" ? [[target, state]] : [],
      ),
    );
  });

/** The rejected targets of one family, for the public trends lists. */
export const rejectedTrendTargets = async (
  db: D1Database,
  kind: TrendKind,
): Promise<Result<ReadonlySet<string>, RepositoryError>> => {
  const reviews = await listTrendReviews(db, kind);
  if (reviews.isErr()) {
    return err(reviews.error);
  }
  return ok(
    new Set(
      [...reviews.value.entries()]
        .filter(([, state]) => state === "Rejected")
        .map(([target]) => target),
    ),
  );
};

/** Record a moderator decision (`Approved` or `Rejected`) for one target. */
export const setTrendReview = async (
  db: D1Database,
  kind: TrendKind,
  target: string,
  state: TrendState,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      qb
        .insert(t.trendReviews)
        .values({ kind: kind, target: target, state: state, reviewedAt: nowIso() })
        .onConflictDoUpdate({
          target: [t.trendReviews.kind, t.trendReviews.target],
          set: { state: sql`excluded.state`, reviewedAt: sql`excluded.reviewed_at` },
        }),
    ).run();
  });
