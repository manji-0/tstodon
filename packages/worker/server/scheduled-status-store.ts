import { and, eq, sql } from "drizzle-orm";
import { qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import {
  type ApiMediaAttachmentJSON,
  type ApiScheduledStatusJSON,
  isQuotePolicyName,
  isStatusVisibilityParam,
} from "@tstodon/api";
import { parseJsonColumn } from "./json-column";
import type { Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { parseRows, runD1, type RepositoryError } from "./d1";
import { idCursorFragment, newestFirst, type IdCursor } from "./id-cursor";
import { newEntityId } from "./ids";

/** The validated params of a scheduled post, replayed by the publisher. */
export const ScheduledStatusParamsSchema = z.object({
  text: z.string(),
  visibility: z.string().min(1),
  spoiler_text: z.string(),
  sensitive: z.boolean(),
  language: z.string().nullable(),
  media_ids: z.array(z.string()),
  media_attributes: z.array(
    z.object({
      id: z.string().min(1),
      description: z.string().optional(),
      focus: z.string().optional(),
    }),
  ),
  poll: z
    .object({
      options: z.array(z.string()),
      expires_in: z.number(),
      multiple: z.boolean(),
      hide_totals: z.boolean(),
    })
    .nullable(),
  in_reply_to_id: z.string().nullable(),
  quote_policy: z.string().nullable().optional(),
  /** The status the post quotes (Mastodon 4.5), resolved again when it is published. */
  quoted_status_id: z.string().nullable().optional(),
});

export type ScheduledStatusParams = z.infer<typeof ScheduledStatusParamsSchema>;

export type ScheduledStatusRow = Readonly<{
  id: string;
  accountId: string;
  scheduledAt: string;
  params: ScheduledStatusParams;
  createdAt: string;
}>;

/** Mastodon requires a scheduled post to be at least five minutes away. */
export const MIN_SCHEDULE_OFFSET_MS = 5 * 60 * 1000;

const ScheduledStatusRowSchema = z.object({
  id: z.string(),
  account_id: z.string(),
  params_json: z.string(),
  scheduled_at: z.string(),
  created_at: z.string(),
});

const rowFromRow = (
  row: z.infer<typeof ScheduledStatusRowSchema>,
): ScheduledStatusRow | undefined => {
  const params = parseJsonColumn(ScheduledStatusParamsSchema, row.params_json);
  if (params.isErr()) {
    return undefined;
  }
  return {
    id: row.id,
    accountId: row.account_id,
    scheduledAt: row.scheduled_at,
    params: params.value,
    createdAt: row.created_at,
  };
};

const SELECT = sql`id, account_id, params_json, scheduled_at, created_at`;

export const insertScheduledStatus = async (
  db: D1Database,
  input: Readonly<{
    accountId: string;
    params: ScheduledStatusParams;
    scheduledAt: string;
  }>,
): Promise<Result<ScheduledStatusRow, RepositoryError>> =>
  runD1(async () => {
    const id = newEntityId();
    const now = nowIso();
    await d1PrepareTyped(
      db,
      qb.insert(t.scheduledStatuses).values({
        id: id,
        accountId: input.accountId,
        paramsJson: JSON.stringify(input.params),
        scheduledAt: input.scheduledAt,
        createdAt: now,
        updatedAt: now,
      }),
    ).run();
    return {
      id,
      accountId: input.accountId,
      scheduledAt: input.scheduledAt,
      params: input.params,
      createdAt: now,
    };
  });

export const listScheduledStatuses = async (
  db: D1Database,
  accountId: string,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<ReadonlyArray<ScheduledStatusRow>, RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const rows = await d1PrepareTyped(
      db,
      sql`SELECT ${SELECT} FROM scheduled_statuses
         WHERE account_id = ${accountId} ${where} ${order} LIMIT ${limit}`,
    ).all();
    const page = parseRows(ScheduledStatusRowSchema, rows.results).flatMap((row) => {
      const parsed = rowFromRow(row);
      return parsed ? [parsed] : [];
    });
    return newestFirst(cursor, page);
  });

export const findScheduledStatus = async (
  db: D1Database,
  accountId: string,
  id: string,
): Promise<Result<ScheduledStatusRow | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      sql`SELECT ${SELECT} FROM scheduled_statuses WHERE account_id = ${accountId} AND id = ${id} LIMIT 1`,
    ).all();
    const row = parseRows(ScheduledStatusRowSchema, rows.results)[0];
    return row ? rowFromRow(row) : undefined;
  });

export const updateScheduledStatusAt = async (
  db: D1Database,
  accountId: string,
  id: string,
  scheduledAt: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .update(t.scheduledStatuses)
        .set({ scheduledAt: scheduledAt, updatedAt: nowIso() })
        .where(and(eq(t.scheduledStatuses.accountId, accountId), eq(t.scheduledStatuses.id, id)))
        .returning({ id: t.scheduledStatuses.id }),
    ).all();
    return (rows.results?.length ?? 0) > 0;
  });

export const deleteScheduledStatus = async (
  db: D1Database,
  accountId: string,
  id: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .delete(t.scheduledStatuses)
        .where(and(eq(t.scheduledStatuses.accountId, accountId), eq(t.scheduledStatuses.id, id)))
        .returning({ id: t.scheduledStatuses.id }),
    ).all();
    return (rows.results?.length ?? 0) > 0;
  });

/** Posts whose time has come, oldest first, across all accounts. */
export const listDueScheduledStatuses = async (
  db: D1Database,
  now: string,
  limit: number,
): Promise<Result<ReadonlyArray<ScheduledStatusRow>, RepositoryError>> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      sql`SELECT ${SELECT} FROM scheduled_statuses WHERE scheduled_at <= ${now} ORDER BY scheduled_at ASC LIMIT ${limit}`,
    ).all();
    return parseRows(ScheduledStatusRowSchema, rows.results).flatMap((row) => {
      const parsed = rowFromRow(row);
      return parsed ? [parsed] : [];
    });
  });

/** The ScheduledStatus document Mastodon returns for a scheduled post. */
export const scheduledStatusDocument = (
  row: ScheduledStatusRow,
  media: ReadonlyArray<ApiMediaAttachmentJSON>,
): ApiScheduledStatusJSON => ({
  id: row.id,
  scheduled_at: row.scheduledAt,
  params: {
    text: row.params.text,
    media_ids: row.params.media_ids.length > 0 ? [...row.params.media_ids] : null,
    sensitive: row.params.sensitive,
    spoiler_text: row.params.spoiler_text.length > 0 ? row.params.spoiler_text : null,
    visibility: isStatusVisibilityParam(row.params.visibility) ? row.params.visibility : null,
    language: row.params.language,
    scheduled_at: null,
    poll: row.params.poll
      ? {
          options: [...row.params.poll.options],
          expires_in: row.params.poll.expires_in,
          multiple: row.params.poll.multiple,
          hide_totals: row.params.poll.hide_totals,
        }
      : null,
    idempotency: null,
    with_rate_limit: false,
    in_reply_to_id: row.params.in_reply_to_id,
    quoted_status_id: row.params.quoted_status_id ?? null,
    quote_approval_policy:
      row.params.quote_policy && isQuotePolicyName(row.params.quote_policy)
        ? row.params.quote_policy
        : null,
    application_id: null,
  },
  media_attachments: [...media],
});
