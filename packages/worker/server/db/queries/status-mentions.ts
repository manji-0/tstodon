import { and, eq, sql } from "drizzle-orm";
import { inJsonList, literal, notInJsonList, qb } from "../builder";
import * as t from "../schema";

/**
 * A silent mention never replaces one the note already addressed them with.
 */
export const insertSilentStatusMentionsJson = (
  statusId: string,
  accountIdsJson: string,
) => sql`INSERT OR IGNORE INTO ${t.statusMentions} (status_id, account_id, silent)
SELECT ${statusId}, value, 1 FROM json_each(${accountIdsJson}) ORDER BY key`;

/**
 * A real mention promotes a silent one, as Mastodon sets `mentions.silent`
 * to false. One statement however many accounts, in the order the note names them.
 */
export const insertStatusMentionsJson = (
  statusId: string,
  accountIdsJson: string,
) => sql`INSERT INTO ${t.statusMentions} (status_id, account_id, silent)
SELECT ${statusId}, value, 0 FROM json_each(${accountIdsJson}) WHERE true ORDER BY key
ON CONFLICT(status_id, account_id) DO UPDATE SET silent = 0`;

/**
 * Only the mentions a note shows: a silent one only lets the account read it.
 */
export const listStatusMentionsByIds = (idsJson: string) =>
  qb
    .select({ status_id: t.statusMentions.statusId, account_id: t.statusMentions.accountId })
    .from(t.statusMentions)
    .where(
      and(inJsonList(t.statusMentions.statusId, idsJson), eq(t.statusMentions.silent, literal(0))),
    );

/**
 * A mention a local note's edit drops becomes silent, as Mastodon's
 * `ProcessMentionsService#assign_mentions!`: the account keeps its access to
 * the note and leaves its mentions.
 */
export const silenceStatusMentionsExcept = (statusId: string, mentionedIdsJson: string) =>
  qb
    .update(t.statusMentions)
    .set({ silent: 1 })
    .where(
      and(
        eq(t.statusMentions.statusId, statusId),
        eq(t.statusMentions.silent, literal(0)),
        notInJsonList(t.statusMentions.accountId, mentionedIdsJson),
      ),
    );
