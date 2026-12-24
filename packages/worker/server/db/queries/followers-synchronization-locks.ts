import { and, eq, lt, or, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Take the lock of a synchronization job: a row when it was free, or held
 * since before `staleBefore` (by a job that was lost); none when it is held.
 */
export const lockFollowersSynchronization = statement<
  [actorUri: string, url: string, digest: string, lockedAt: string, staleBefore: string]
>((actorUri, url, digest, lockedAt, staleBefore) =>
  qb
    .insert(t.followersSynchronizationLocks)
    .values({ actorUri: actorUri, url: url, digest: digest, lockedAt: lockedAt })
    .onConflictDoUpdate({
      target: [
        t.followersSynchronizationLocks.actorUri,
        t.followersSynchronizationLocks.url,
        t.followersSynchronizationLocks.digest,
      ],
      set: { lockedAt: sql`excluded.locked_at` },
      setWhere: lt(t.followersSynchronizationLocks.lockedAt, staleBefore),
    })
    .returning({ actor_uri: t.followersSynchronizationLocks.actorUri }),
);

/**
 * Free the lock of a job that ran, and any lock left by a job that was lost.
 */
export const unlockFollowersSynchronization = statement<
  [actorUri: string, url: string, digest: string, staleBefore: string]
>((actorUri, url, digest, staleBefore) =>
  qb
    .delete(t.followersSynchronizationLocks)
    .where(
      or(
        and(
          eq(t.followersSynchronizationLocks.actorUri, actorUri),
          eq(t.followersSynchronizationLocks.url, url),
          eq(t.followersSynchronizationLocks.digest, digest),
        ),
        lt(t.followersSynchronizationLocks.lockedAt, staleBefore),
      ),
    ),
);
