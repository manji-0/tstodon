import { InboxClaim, type InboxClaimValue } from "@tstodon/domain";
import { schemaResult } from "@tstodon/core";
import type { Result } from "neverthrow";
import { z } from "zod";
import { runD1, type RepositoryError } from "./d1";
import type { InboxTarget } from "./inbox/handler";
import { CountedRow, queryTyped, runTyped } from "./typed-sql";
import {
  claimInboxActivity as claimInboxActivitySql,
  completeInboxActivity as completeInboxActivitySql,
  findInboxActivityState as findInboxActivityStateSql,
  releaseInboxActivity as releaseInboxActivitySql,
  releaseStaleInboxClaims as releaseStaleInboxClaimsSql,
} from "./db/queries/inbox-activities";

const StateRow = z.object({ state: z.literal(["Processing", "Processed"]) });

const parseEmbeddedUndo = schemaResult(
  z.looseObject({ type: z.literal("Undo"), object: z.looseObject({ id: z.string().min(1) }) }),
);

const parseCreate = schemaResult(z.looseObject({ type: z.literal("Create") }));

/**
 * What a delivery is claimed under, so its redelivery is a duplicate: the
 * activity's id, and for an `Undo` that embeds what it undoes, that
 * activity's id as well. An `Undo`'s own id does not tell two of them apart:
 * Mastodon's `Undo(Follow)` is `<actor>#follows/<n>/undo`, where `n` is the
 * id of the follow request while the follow is pending and of the follow once
 * it is accepted. Those are two tables, so an actor's undo of a pending
 * request and its later undo of a follow can carry one id, and Mastodon does
 * not match an `Undo` by its id either (`Undo#undo_follow`).
 *
 * A `Create` that comes to a personal inbox is claimed for that inbox: the
 * same activity at another account's inbox, or at the shared one, is another
 * delivery. Mastodon processes each, and one at a personal inbox gives a note
 * it holds to the inbox's owner (`Create#postprocess_audience_and_deliver`).
 */
export const inboxClaimKey = (activityId: string, payload: unknown, inbox: InboxTarget): string => {
  const undo = parseEmbeddedUndo(payload);
  if (undo.isOk()) {
    return `${activityId} undoes ${undo.value.object.id}`;
  }
  return inbox.kind === "Personal" && parseCreate(payload).isOk()
    ? `${activityId} to ${inbox.username.toLowerCase()}`
    : activityId;
};

/** The stored state of an activity id, `undefined` when the inbox holds no row for it. */
export const inboxActivityState = async (
  db: D1Database,
  activityId: string,
): Promise<Result<"Processing" | "Processed" | undefined, RepositoryError>> =>
  runD1(async () => {
    const [row] = await queryTyped(db, findInboxActivityStateSql(activityId), StateRow);
    return row?.state;
  });

/**
 * Claim `activityId` for this delivery (see `claimInboxActivity.sql`). When
 * another delivery holds it, its state says whether that one is still
 * applying it; a row gone between the two reads was released, and counts as
 * in flight so the sender retries.
 */
export const claimInboxActivity = async (
  db: D1Database,
  input: Readonly<{ activityId: string; payload: unknown }>,
  nowMs: number = Date.now(),
): Promise<Result<InboxClaimValue, RepositoryError>> =>
  runD1(async (): Promise<InboxClaimValue> => {
    const claimed = await queryTyped(
      db,
      claimInboxActivitySql(
        input.activityId,
        JSON.stringify(input.payload),
        new Date(nowMs).toISOString(),
        InboxClaim.staleBefore(nowMs),
      ),
      CountedRow,
    );
    if (claimed.length > 0) {
      return { kind: "Acquired" };
    }
    const [held] = await queryTyped(db, findInboxActivityStateSql(input.activityId), StateRow);
    return held?.state === "Processed" ? { kind: "Processed" } : { kind: "InFlight" };
  });

/** Mark a claimed activity handled; `kind` is its type, or the rejection's kind. */
export const completeInboxActivity = async (
  db: D1Database,
  activityId: string,
  kind: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await runTyped(db, completeInboxActivitySql(activityId, kind));
  });

/** Give back the claim of an activity whose apply failed. */
export const releaseInboxActivity = async (
  db: D1Database,
  activityId: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await runTyped(db, releaseInboxActivitySql(activityId));
  });

/** Delete up to `limit` stale claims (see `releaseStaleInboxClaims.sql`); returns how many went. */
export const releaseStaleInboxClaims = async (
  db: D1Database,
  nowMs: number = Date.now(),
  limit: number = 500,
): Promise<Result<number, RepositoryError>> =>
  runD1(
    async () =>
      (await runTyped(db, releaseStaleInboxClaimsSql(InboxClaim.staleBefore(nowMs), limit))).meta
        .changes ?? 0,
  );
