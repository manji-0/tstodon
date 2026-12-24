import { desc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const findOutboundActivity = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.outboundActivities.id,
      account_id: t.outboundActivities.accountId,
      kind: t.outboundActivities.kind,
      payload_json: t.outboundActivities.payloadJson,
      created_at: t.outboundActivities.createdAt,
    })
    .from(t.outboundActivities)
    .where(eq(t.outboundActivities.id, id)),
);

/**
 * An outbound activity with its signer's username and key: its account's, or
 * the ones kept for a deleted account's last activity. Both NULL for the
 * instance actor, or when the account is gone. The account's last key rotation
 * tells a Linked Data signature stored before it, made with the old key;
 * `forward_of` tells a forwarded body, whose signature is not ours to make.
 */
export const findOutboundActivityWithSigner = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.outboundActivities.id,
      account_id: t.outboundActivities.accountId,
      kind: t.outboundActivities.kind,
      payload_json: t.outboundActivities.payloadJson,
      created_at: t.outboundActivities.createdAt,
      synchronize_followers: t.outboundActivities.synchronizeFollowers,
      forward_of: t.outboundActivities.forwardOf,
      signer_username:
        sql`COALESCE(${t.accounts.username}, ${t.outboundDepartedSigners.username})`.as(
          "signer_username",
        ),
      signer_private_key_jwk:
        sql`COALESCE(${t.accounts.privateKeyJwk}, ${t.outboundDepartedSigners.privateKeyJwk})`.as(
          "signer_private_key_jwk",
        ),
      signer_key_rotated_at: sql`${t.accounts.keyRotatedAt}`.as("signer_key_rotated_at"),
    })
    .from(t.outboundActivities)
    .leftJoin(t.accounts, eq(t.accounts.id, t.outboundActivities.accountId))
    .leftJoin(
      t.outboundDepartedSigners,
      eq(t.outboundDepartedSigners.activityId, t.outboundActivities.id),
    )
    .where(eq(t.outboundActivities.id, id)),
);

/**
 * A NULL account marks an activity the instance actor signs.
 */
export const insertOutboundActivity = statement<
  [
    id: string,
    accountId: string | null,
    kind: string,
    payloadJson: string,
    createdAt: string,
    synchronizeFollowers: number,
  ]
>((id, accountId, kind, payloadJson, createdAt, synchronizeFollowers) =>
  qb.insert(t.outboundActivities).values({
    id: id,
    accountId: accountId,
    kind: kind,
    payloadJson: payloadJson,
    createdAt: createdAt,
    synchronizeFollowers: synchronizeFollowers,
  }),
);

export const listOutboundActivities = statement<[accountId: string, limit: number]>(
  (accountId, limit) =>
    qb
      .select({
        id: t.outboundActivities.id,
        account_id: t.outboundActivities.accountId,
        kind: t.outboundActivities.kind,
        payload_json: t.outboundActivities.payloadJson,
        created_at: t.outboundActivities.createdAt,
      })
      .from(t.outboundActivities)
      .where(eq(t.outboundActivities.accountId, accountId))
      .orderBy(desc(t.outboundActivities.id))
      .limit(limit),
);

/**
 * Up to `limit` of the oldest outbound activities created before
 * `createdBefore` that nothing reads any more. An activity stays while a
 * delivery row of it is unfinished (any state but `Delivered`, `Failed`,
 * `Expanded`, `Skipped`): the delivery Workflow and `ExpandFollowers` read its
 * JSON; a missing activity would fail the delivery as a 404.
 * Nothing else reads a stored activity: the ActivityPub outbox renders the
 * statuses as they are now, and `Undo` and `Delete` are built from
 * `outbound_follows`, the statuses and the interaction tables, not from here.
 */
export const pruneOutboundActivities = statement<[createdBefore: string, limit: number]>(
  (createdBefore, limit) =>
    qb.delete(t.outboundActivities).where(sql`${t.outboundActivities.id} IN (
    SELECT o.id FROM outbound_activities o
    WHERE o.created_at < ${createdBefore}
      AND NOT EXISTS (
        SELECT 1 FROM outbox_deliveries d
        WHERE d.activity_id = o.id AND d.inbox_url IS NULL
          AND d.kind NOT IN ('Delivered', 'Failed', 'Expanded', 'Skipped')
      )
      AND NOT EXISTS (
        SELECT 1 FROM outbox_deliveries d
        WHERE d.activity_id = o.id AND d.inbox_url IS NOT NULL
          AND d.kind NOT IN ('Delivered', 'Failed', 'Expanded', 'Skipped')
      )
    ORDER BY o.created_at
    LIMIT ${limit}
  )`),
);
