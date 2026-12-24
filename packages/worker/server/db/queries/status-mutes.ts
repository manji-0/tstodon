import { and, eq, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const listStatusMuteRoots = (accountId: string) =>
  qb
    .select({ thread_root_status_id: t.statusMutes.threadRootStatusId })
    .from(t.statusMutes)
    .where(eq(t.statusMutes.accountId, accountId));

export const muteStatus = (accountId: string, threadRootStatusId: string, createdAt: string) =>
  qb
    .insert(t.statusMutes)
    .values({ accountId: accountId, threadRootStatusId: threadRootStatusId, createdAt: createdAt })
    .onConflictDoNothing({ target: [t.statusMutes.accountId, t.statusMutes.threadRootStatusId] });

export const purgeRemoteActorStatusMutes = (actorUri: string) =>
  qb
    .delete(t.statusMutes)
    .where(
      sql`${t.statusMutes.threadRootStatusId} IN (SELECT id FROM remote_statuses WHERE actor_uri = ${actorUri})`,
    );

export const unmuteStatus = (accountId: string, threadRootStatusId: string) =>
  qb
    .delete(t.statusMutes)
    .where(
      and(
        eq(t.statusMutes.accountId, accountId),
        eq(t.statusMutes.threadRootStatusId, threadRootStatusId),
      ),
    )
    .returning({ thread_root_status_id: t.statusMutes.threadRootStatusId });
