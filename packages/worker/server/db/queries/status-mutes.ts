import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const listStatusMuteRoots = statement<[accountId: string]>((accountId) =>
  qb
    .select({ thread_root_status_id: t.statusMutes.threadRootStatusId })
    .from(t.statusMutes)
    .where(eq(t.statusMutes.accountId, accountId)),
);

export const muteStatus = statement<
  [accountId: string, threadRootStatusId: string, createdAt: string]
>((accountId, threadRootStatusId, createdAt) =>
  qb
    .insert(t.statusMutes)
    .values({ accountId: accountId, threadRootStatusId: threadRootStatusId, createdAt: createdAt })
    .onConflictDoNothing({ target: [t.statusMutes.accountId, t.statusMutes.threadRootStatusId] }),
);

export const purgeRemoteActorStatusMutes = statement<[actorUri: string]>((actorUri) =>
  qb
    .delete(t.statusMutes)
    .where(
      sql`${t.statusMutes.threadRootStatusId} IN (SELECT id FROM remote_statuses WHERE actor_uri = ${actorUri})`,
    ),
);

export const unmuteStatus = statement<[accountId: string, threadRootStatusId: string]>(
  (accountId, threadRootStatusId) =>
    qb
      .delete(t.statusMutes)
      .where(
        and(
          eq(t.statusMutes.accountId, accountId),
          eq(t.statusMutes.threadRootStatusId, threadRootStatusId),
        ),
      )
      .returning({ thread_root_status_id: t.statusMutes.threadRootStatusId }),
);
