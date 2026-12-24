import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import { z } from "zod";
import { ok, type Result } from "neverthrow";
import { nowIso } from "./clock";
import { parseRows, type RepositoryError, runD1 } from "./d1";
import { parseJsonColumn } from "./json-column";

const OwedRowSchema = z.object({
  kind: z.union([z.literal("Created"), z.literal("Edited")]),
  token: z.string().min(1),
  created_at: z.string().min(1),
  mentions_json: z.string(),
});

/**
 * The late work a stored remote note is still owed (`remote_status_owed`):
 * what runs after the batch that writes its row. `Created` is a note an inbox
 * activity stored: its mentions are notified and it is streamed as new.
 * `Edited` is an `Update` that changed its content: its boosters are notified
 * and the edit is streamed. `token` names the delivery that wrote the marker.
 * `mentions` are the local accounts an edit newly mentions, which only the
 * delivery that wrote the marker could tell; none for a `Created` marker.
 */
export type OwedMarker = Readonly<{
  kind: z.infer<typeof OwedRowSchema>["kind"];
  token: string;
  createdAt: string;
  mentions: ReadonlyArray<string>;
}>;

/**
 * How long a delivery holds the late steps of a marker. A delivery that was
 * cut off in them keeps the others away for this long.
 */
export const OWED_LEASE_SECONDS = 60;

/**
 * A marker whose late steps this delivery runs, and no other until
 * `heldUntil` (`claimed_until`): it wrote the marker, or took the lease of
 * one that nobody held ({@link claimOwed}).
 */
export type HeldOwed = OwedMarker & Readonly<{ heldUntil: string }>;

const leaseEnd = (nowMs: number): string =>
  new Date(nowMs + OWED_LEASE_SECONDS * 1000).toISOString();

export const newOwedMarker = (
  kind: OwedMarker["kind"],
  mentions: ReadonlyArray<string> = [],
): HeldOwed => ({
  kind,
  token: crypto.randomUUID(),
  createdAt: nowIso(),
  mentions,
  heldUntil: leaseEnd(Date.now()),
});

/**
 * The statement that writes `marker` for `statusId`, for the batch that
 * writes the status row. A marker of the same kind left by an earlier
 * delivery is replaced: its token, time, mentions and lease become this
 * delivery's.
 */
export const owedStatement = (
  db: D1Database,
  statusId: string,
  marker: HeldOwed,
): D1PreparedStatement =>
  d1PrepareTyped(
    db,
    qb
      .insert(t.remoteStatusOwed)
      .values({
        statusId: statusId,
        kind: marker.kind,
        token: marker.token,
        createdAt: marker.createdAt,
        mentionsJson: JSON.stringify(marker.mentions),
        claimedUntil: marker.heldUntil,
      })
      .onConflictDoUpdate({
        target: [t.remoteStatusOwed.statusId, t.remoteStatusOwed.kind],
        set: {
          token: sql`excluded.token`,
          createdAt: sql`excluded.created_at`,
          mentionsJson: sql`excluded.mentions_json`,
          claimedUntil: sql`excluded.claimed_until`,
        },
      }),
  );

/**
 * Take the late steps of `marker`, which another delivery wrote, for this
 * one. `undefined` when a delivery holds them now, or the marker is gone or
 * replaced: they are not this delivery's to run. The check and the write are
 * one statement, so of two deliveries that find the marker at the same
 * moment one runs the steps. A lease that is past was a delivery's that was
 * cut off, and is taken over.
 */
export const claimOwed = (
  db: D1Database,
  statusId: string,
  marker: OwedMarker,
  nowMs: number = Date.now(),
): Promise<Result<HeldOwed | undefined, RepositoryError>> =>
  runD1(async () => {
    const heldUntil = leaseEnd(nowMs);
    const claimed = await d1PrepareTyped(
      db,
      qb
        .update(t.remoteStatusOwed)
        .set({ claimedUntil: heldUntil })
        .where(
          and(
            eq(t.remoteStatusOwed.statusId, statusId),
            eq(t.remoteStatusOwed.kind, marker.kind),
            eq(t.remoteStatusOwed.token, marker.token),
            or(
              isNull(t.remoteStatusOwed.claimedUntil),
              lt(t.remoteStatusOwed.claimedUntil, new Date(nowMs).toISOString()),
            ),
          ),
        )
        .returning({ token: t.remoteStatusOwed.token }),
    ).all();
    return claimed.results.length > 0 ? { ...marker, heldUntil } : undefined;
  });

/**
 * Give up the late steps of `held` without finishing them, so the next
 * delivery of the note takes them at once. A lease another delivery has
 * taken over since, or a marker that was replaced, is left as it is.
 */
export const releaseOwed = (
  db: D1Database,
  statusId: string,
  held: HeldOwed,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      qb
        .update(t.remoteStatusOwed)
        .set({ claimedUntil: null })
        .where(
          and(
            eq(t.remoteStatusOwed.statusId, statusId),
            eq(t.remoteStatusOwed.kind, held.kind),
            eq(t.remoteStatusOwed.token, held.token),
            eq(t.remoteStatusOwed.claimedUntil, held.heldUntil),
          ),
        ),
    ).run();
  });

/** The markers of `statusId`: one per kind at most, none when nothing is owed. */
export const listOwed = (
  db: D1Database,
  statusId: string,
): Promise<Result<ReadonlyArray<OwedMarker>, RepositoryError>> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .select({
          kind: t.remoteStatusOwed.kind,
          token: t.remoteStatusOwed.token,
          created_at: t.remoteStatusOwed.createdAt,
          mentions_json: t.remoteStatusOwed.mentionsJson,
        })
        .from(t.remoteStatusOwed)
        .where(eq(t.remoteStatusOwed.statusId, statusId)),
    ).all();
    return parseRows(OwedRowSchema, rows.results).map((row) => ({
      kind: row.kind,
      token: row.token,
      createdAt: row.created_at,
      mentions: parseJsonColumn(z.array(z.string()), row.mentions_json).unwrapOr([]),
    }));
  });

/**
 * Delete the markers a delivery finished. A marker another delivery has
 * replaced since holds another token and stays: that delivery's work is not
 * this one's to call done.
 */
export const clearOwed = async (
  db: D1Database,
  statusId: string,
  markers: ReadonlyArray<OwedMarker>,
): Promise<Result<void, RepositoryError>> => {
  if (markers.length === 0) {
    return ok(undefined);
  }
  const cleared = await runD1(() =>
    db.batch(
      markers.map((marker) =>
        d1PrepareTyped(
          db,
          qb
            .delete(t.remoteStatusOwed)
            .where(
              and(
                eq(t.remoteStatusOwed.statusId, statusId),
                eq(t.remoteStatusOwed.kind, marker.kind),
                eq(t.remoteStatusOwed.token, marker.token),
              ),
            ),
        ),
      ),
    ),
  );
  return cleared.map(() => undefined);
};

/**
 * How long a marker waits for the redelivery that finishes its work: a
 * sender retries a failed delivery for some days and then gives up. A week
 * is also the least the inbox keeps its dedupe rows
 * (`INBOX_ACTIVITY_RETENTION_DAYS`).
 */
export const OWED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Delete the markers older than {@link OWED_RETENTION_MS}: their sender gave
 * up, so the work they name stays undone. The counts of what was abandoned,
 * by marker kind.
 */
export const deleteAbandonedOwed = (
  db: D1Database,
  nowMs: number = Date.now(),
): Promise<Result<Readonly<{ created: number; edited: number }>, RepositoryError>> =>
  runD1(async () => {
    const deleted = await d1PrepareTyped(
      db,
      qb
        .delete(t.remoteStatusOwed)
        .where(lt(t.remoteStatusOwed.createdAt, new Date(nowMs - OWED_RETENTION_MS).toISOString()))
        .returning({
          kind: t.remoteStatusOwed.kind,
          token: t.remoteStatusOwed.token,
          created_at: t.remoteStatusOwed.createdAt,
          mentions_json: t.remoteStatusOwed.mentionsJson,
        }),
    ).all();
    const kinds = parseRows(OwedRowSchema, deleted.results).map((row) => row.kind);
    return {
      created: kinds.filter((kind) => kind === "Created").length,
      edited: kinds.filter((kind) => kind === "Edited").length,
    };
  });
