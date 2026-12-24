import { and, eq, sql } from "drizzle-orm";
import { inJsonList, literal, qb } from "./db/builder";
import * as t from "./db/schema";
import {
  IsoInstant,
  type RemoteAttachment,
  RemoteAttachmentSchema,
  RemotePoll,
  QuoteInteractionPolicy,
  RemoteStatus,
  type RemovedRemoteStatus,
  StatusId,
  Visibility,
} from "@tstodon/domain";
import type { Statement } from "./db/builder";
import { schemaResult, warmSchemas } from "@tstodon/core";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import type { NoteReplyTo } from "./activitypub";
import { nowIso } from "./clock";
import { rerollEntityId } from "./ids";
import {
  foundRow,
  jsonStringArray,
  okValues,
  parseRows,
  type RepositoryError,
  runD1,
  runD1Batch,
  type StoredRowInvalid,
} from "./d1";
import { remoteSearchDocumentStatements } from "./status-search-documents";
import { removedBoostsFromRows } from "./removed-boost";
import { parseJsonColumn, parseJsonText } from "./json-column";
import { htmlHashtags, recordTagNames, searchableTagNames } from "./hashtags";
import { refuseReplacedRemoteStatus as refuseReplacedRemoteStatusSql } from "./db/queries/remote-status-edits";
import {
  deleteUnindexedRemoteStatusTags as deleteUnindexedRemoteStatusTagsSql,
  insertUnindexedRemoteStatusTags as insertUnindexedRemoteStatusTagsSql,
  listRemoteStatusTags as listRemoteStatusTagsSql,
} from "./db/queries/remote-status-tags";
import { refuseBuriedRemoteStatus as refuseBuriedRemoteStatusSql } from "./db/queries/remote-status-tombstones";
import {
  claimRemoteStatusThreadBackfill as claimRemoteStatusThreadBackfillSql,
  releaseRemoteStatusThreadBackfill as releaseRemoteStatusThreadBackfillSql,
  findRemoteStatusThreadRefresh as findRemoteStatusThreadRefreshSql,
  finishRemoteStatusThreadBackfill as finishRemoteStatusThreadBackfillSql,
  deleteRemoteStatusByObjectUri as deleteRemoteStatusByObjectUriSql,
  findRemoteStatusById as findRemoteStatusByIdSql,
  findRemoteStatusByObjectUri as findRemoteStatusByObjectUriSql,
  findRemoteStatusesByIds as findRemoteStatusesByIdsSql,
  findRemoteStatusRefsByObjectUris as findRemoteStatusRefsByObjectUrisSql,
  markRemoteStatusesTagsIndexed as markRemoteStatusesTagsIndexedSql,
  listUnindexedRemoteStatuses as listUnindexedRemoteStatusesSql,
  markRemoteStatusTagsIndexed as markRemoteStatusTagsIndexedSql,
  markRemotePollFetched as markRemotePollFetchedSql,
  insertRemoteStatus as insertRemoteStatusSql,
  upsertRemoteStatus as upsertRemoteStatusSql,
} from "./db/queries/remote-statuses";
import { listLocalBoostsOfRemoteObject as listLocalBoostsOfRemoteObjectSql } from "./db/queries/statuses";
import { insertUnindexedRemoteTagNames as insertUnindexedRemoteTagNamesSql } from "./db/queries/tags";
import { settleRemotePollVotesStatement } from "./remote-poll-vote-store";
import { d1PrepareTyped, queryTyped, runTyped } from "./typed-sql";

const IdRow = z.object({ id: z.string() });
const VisibilityRow = z.object({ visibility: z.string() });
const IdObjectUriActorUriRow = z.object({
  id: z.string(),
  object_uri: z.string(),
  actor_uri: z.string(),
});
const UnindexedRemoteStatusRow = z.object({
  id: z.string(),
  content_html: z.string(),
  visibility: z.string(),
});

export const RemoteStatusRowSchema = z.object({
  id: z.string().min(1),
  actor_uri: z.string().min(1),
  object_uri: z.string().min(1),
  url: z.string().nullable(),
  content_html: z.string(),
  spoiler_text: z.string(),
  visibility: z.string().min(1),
  sensitive: z.number(),
  language: z.string().nullable(),
  published_at: z.string().min(1),
  edited_at: z.string().nullable(),
  media_json: z.string(),
  card_json: z.string().nullable(),
  poll_json: z.string().nullable(),
  quote_policy_json: z.string().nullable(),
});

export type RemoteStatusRow = z.infer<typeof RemoteStatusRowSchema>;

export const parseRemoteStatusRow = schemaResult(RemoteStatusRowSchema);

const mediaFromJson = (raw: string): ReadonlyArray<RemoteAttachment> => {
  const parsed = schemaResult(z.array(RemoteAttachmentSchema))(parseJsonText(raw).unwrapOr([]));
  return parsed.isOk() ? parsed.value : [];
};

/** A missing or unreadable poll column reads as no poll; the note itself still shows. */
const pollFromJson = (raw: string | null): RemotePoll => {
  if (raw === null) {
    return RemotePoll.none;
  }
  const parsed = RemotePoll.parse(parseJsonText(raw).unwrapOr(null));
  return parsed.isOk() ? parsed.value : RemotePoll.none;
};

/** A missing or unreadable policy column reads as no policy: only the author may quote. */
const quotePolicyFromJson = (raw: string | null): QuoteInteractionPolicy =>
  raw === null
    ? QuoteInteractionPolicy.none
    : parseJsonColumn(QuoteInteractionPolicy.schema, raw).unwrapOr(QuoteInteractionPolicy.none);

/** A stored remote status row that does not read as a status, and the author it names. */
export type InvalidRemoteStatusRow = StoredRowInvalid & Readonly<{ actorUri: string }>;

export const remoteStatusFromRow = (
  row: RemoteStatusRow,
): Result<RemoteStatus, InvalidRemoteStatusRow> => {
  const invalid: InvalidRemoteStatusRow = {
    kind: "StoredRowInvalid",
    fault: "Values",
    id: row.id,
    actorUri: row.actor_uri,
  };
  const id = StatusId.parse(row.id);
  const publishedAt = IsoInstant.parse(row.published_at);
  const editedAt = IsoInstant.parse(row.edited_at ?? "").unwrapOr(undefined);
  const visibility = Visibility.fromParam(row.visibility);
  if (id.isErr() || publishedAt.isErr() || (row.edited_at && !editedAt) || visibility.isErr()) {
    return err(invalid);
  }
  return RemoteStatus.fromFetched({
    id: id.value,
    actorUri: row.actor_uri,
    objectUri: row.object_uri,
    contentHtml: row.content_html,
    spoilerText: row.spoiler_text,
    visibility: visibility.value,
    sensitive: row.sensitive === 1,
    language:
      row.language && row.language.length > 0
        ? { kind: "Present", value: row.language }
        : { kind: "None" },
    publishedAt: publishedAt.value,
    editedAt,
    media: mediaFromJson(row.media_json),
    poll: pollFromJson(row.poll_json),
    quotePolicy: quotePolicyFromJson(row.quote_policy_json),
    ...(row.url ? { url: row.url } : {}),
  }).mapErr(() => invalid);
};

const InvalidRowRef = z.object({ id: z.string(), actor_uri: z.string() });

/**
 * The status a stored row holds, as D1 returned it. A row whose shape does
 * not parse (an empty `published_at`, a `sensitive` that is no number) is
 * invalid as one whose values do not read: both are there, and neither is a
 * status.
 */
const storedRemoteStatus = (raw: unknown): Result<RemoteStatus, InvalidRemoteStatusRow> => {
  const row = parseRemoteStatusRow(raw);
  if (row.isOk()) {
    return remoteStatusFromRow(row.value);
  }
  const ref = schemaResult(InvalidRowRef)(raw);
  return err({
    kind: "StoredRowInvalid",
    fault: "Shape",
    id: ref.isOk() ? ref.value.id : "",
    actorUri: ref.isOk() ? ref.value.actor_uri : "",
  });
};

/** What a read of one stored remote status gives: the status, none, or a row that is no status. */
export type RemoteStatusRead = Result<
  RemoteStatus | undefined,
  RepositoryError | InvalidRemoteStatusRow
>;

/** The first row of a query for one remote status, unparsed, or `undefined` for none. */
const findRow = (db: D1Database, typed: Statement): Promise<Result<unknown, RepositoryError>> =>
  runD1(async () => (await queryTyped(db, typed, z.unknown()))[0]);

const readRemoteStatus = (queried: Result<unknown, RepositoryError>): RemoteStatusRead => {
  if (queried.isErr()) {
    return err(queried.error);
  }
  return queried.value === undefined ? ok(undefined) : storedRemoteStatus(queried.value);
};

/** {@link findDeliveredRemoteStatus}, by id. */
export const findDeliveredRemoteStatusById = async (
  db: D1Database,
  id: string,
): Promise<RemoteStatusRead> => readRemoteStatus(await findRow(db, findRemoteStatusByIdSql(id)));

export const findRemoteStatusById = async (
  db: D1Database,
  id: string,
): Promise<Result<RemoteStatus | undefined, RepositoryError>> =>
  foundRow(await findDeliveredRemoteStatusById(db, id));

/**
 * Claim fetching the status's thread unless one was claimed within `ttlMs`.
 * Resolves to the claim's timestamp, or undefined when another holds it.
 */
export const claimRemoteThreadBackfill = async (
  db: D1Database,
  statusId: string,
  ttlMs: number,
): Promise<Result<string | undefined, RepositoryError>> =>
  runD1(async () => {
    const now = Date.now();
    const claimedAt = new Date(now).toISOString();
    const rows = await queryTyped(
      db,
      claimRemoteStatusThreadBackfillSql(claimedAt, statusId, new Date(now - ttlMs).toISOString()),
      IdRow,
    );
    return rows.length > 0 ? claimedAt : undefined;
  });

/** Give up a claim whose job could not be queued, so the next view tries again. */
export const releaseRemoteThreadBackfill = async (
  db: D1Database,
  statusId: string,
  claimedAt: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await runTyped(db, releaseRemoteStatusThreadBackfillSql(statusId, claimedAt));
  });

const ThreadRefreshRow = z.object({
  context_fetched_at: z.string().nullable(),
  context_refreshed_at: z.string().nullable(),
  context_refresh_count: z.number().nullable(),
});

/** The status's latest thread fetch: its claim, and the claim and count it finished with. */
export type ThreadRefreshRecord = Readonly<{
  claimedAt: string | null;
  finishedClaim: string | null;
  resultCount: number | null;
}>;

/** The thread fetch record of a stored remote status, or undefined when there is none. */
export const findRemoteThreadRefresh = async (
  db: D1Database,
  statusId: string,
): Promise<Result<ThreadRefreshRecord | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, findRemoteStatusThreadRefreshSql(statusId), ThreadRefreshRow);
    const row = rows[0];
    return row
      ? {
          claimedAt: row.context_fetched_at,
          finishedClaim: row.context_refreshed_at,
          resultCount: row.context_refresh_count,
        }
      : undefined;
  });

/** Close the status's current thread fetch claim, with the statuses it stored. */
export const finishRemoteThreadBackfill = async (
  db: D1Database,
  statusId: string,
  resultCount: number,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await runTyped(db, finishRemoteStatusThreadBackfillSql(statusId, resultCount));
  });

/** Stored remote statuses keyed by id; unknown or unreadable rows are left out. */
export const findRemoteStatusesByIds = async (
  db: D1Database,
  ids: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, RemoteStatus>, RepositoryError>> => {
  const unique = [...new Set(ids.filter((id) => id.length > 0))];
  if (unique.length === 0) {
    return ok(new Map<string, RemoteStatus>());
  }
  const queried = await runD1(async () =>
    queryTyped(db, findRemoteStatusesByIdsSql(jsonStringArray(unique)), RemoteStatusRowSchema),
  );
  if (queried.isErr()) {
    return err(queried.error);
  }
  return ok(
    new Map(
      okValues(queried.value.map((row) => remoteStatusFromRow(row))).map((status) => [
        status.id,
        status,
      ]),
    ),
  );
};

/**
 * The status stored at an object URI, for a caller that tells a row that
 * does not read as a status from a failed read: an inbox activity settles
 * the first (it replaces the row, or goes on without it), where a failed
 * read is retried.
 */
export const findDeliveredRemoteStatus = async (
  db: D1Database,
  objectUri: string,
): Promise<RemoteStatusRead> =>
  readRemoteStatus(await findRow(db, findRemoteStatusByObjectUriSql(objectUri)));

/** Remember that `actorUri` deleted its status `objectUri` (Mastodon's `Tombstone`). */
export const recordRemoteTombstone = (
  db: D1Database,
  objectUri: string,
  actorUri: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      sql`INSERT OR IGNORE INTO ${t.remoteStatusTombstones} (object_uri, actor_uri, created_at) VALUES (${objectUri}, ${actorUri}, ${nowIso()})`,
    ).run();
  });

/**
 * The statuses stored at several object URIs, keyed by object URI. A row
 * that does not read as a status is left out, as a caller that goes on
 * without one reads it ({@link readableRow}).
 */
export const findRemoteStatusesByObjectUris = async (
  db: D1Database,
  objectUris: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, RemoteStatus>, RepositoryError>> => {
  const unique = [...new Set(objectUris)];
  if (unique.length === 0) {
    return ok(new Map());
  }
  const rows = await runD1(async () =>
    d1PrepareTyped(
      db,
      qb
        .select({
          id: t.remoteStatuses.id,
          actor_uri: t.remoteStatuses.actorUri,
          object_uri: t.remoteStatuses.objectUri,
          url: t.remoteStatuses.url,
          content_html: t.remoteStatuses.contentHtml,
          spoiler_text: t.remoteStatuses.spoilerText,
          visibility: t.remoteStatuses.visibility,
          sensitive: t.remoteStatuses.sensitive,
          language: t.remoteStatuses.language,
          published_at: t.remoteStatuses.publishedAt,
          edited_at: t.remoteStatuses.editedAt,
          media_json: t.remoteStatuses.mediaJson,
          card_json: t.remoteStatuses.cardJson,
          poll_json: t.remoteStatuses.pollJson,
          quote_policy_json: t.remoteStatuses.quotePolicyJson,
        })
        .from(t.remoteStatuses)
        .where(inJsonList(t.remoteStatuses.objectUri, jsonStringArray(unique))),
    ).all(),
  );
  return rows.map(
    ({ results }) =>
      new Map(
        okValues(results.map((row) => storedRemoteStatus(row))).map((status) => [
          status.objectUri,
          status,
        ]),
      ),
  );
};

export const findRemoteStatusByObjectUri = async (
  db: D1Database,
  objectUri: string,
): Promise<Result<RemoteStatus | undefined, RepositoryError>> =>
  foundRow(await findDeliveredRemoteStatus(db, objectUri));

const StatusTagRow = z.object({ status_id: z.string(), tag: z.string() });

/** The tag names of the given remote statuses in stored order, keyed by status id. */
export const listRemoteStatusTags = async (
  db: D1Database,
  statusIds: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, ReadonlyArray<string>>, RepositoryError>> => {
  const unique = [...new Set(statusIds.filter((id) => id.length > 0))];
  if (unique.length === 0) {
    return ok(new Map());
  }
  const queried = await runD1(async () =>
    queryTyped(db, listRemoteStatusTagsSql(jsonStringArray(unique)), StatusTagRow),
  );
  return queried
    .map((rows) => Map.groupBy(rows, (row) => row.status_id))
    .map((groups) => new Map([...groups].map(([id, rows]) => [id, rows.map((row) => row.tag)])));
};

/**
 * The statements that replace a remote status's indexed tags with `tags`,
 * store their names for hashtag search when its visibility lets anyone read
 * them, and mark the row as indexed so the backfill job skips it. Four
 * statements at most, however many tags.
 */
const remoteStatusTagStatements = (
  db: D1Database,
  statusId: string,
  visibility: Visibility,
  tags: ReadonlyArray<string>,
): D1PreparedStatement[] => [
  d1PrepareTyped(
    db,
    qb.delete(t.remoteStatusTags).where(eq(t.remoteStatusTags.statusId, statusId)),
  ),
  ...(tags.length === 0
    ? []
    : [
        d1PrepareTyped(
          db,
          sql`INSERT OR IGNORE INTO ${t.remoteStatusTags} (status_id, tag)
             SELECT ${statusId}, value FROM json_each(${jsonStringArray(tags)}) ORDER BY key`,
        ),
      ]),
  d1PrepareTyped(db, markRemoteStatusTagsIndexedSql(statusId)),
  ...recordTagNames(db, searchableTagNames(visibility, tags)),
];

/** The row `status` is stored as, without a card: what {@link remoteStatusFromRow} reads back. */
const remoteStatusRowOf = (status: RemoteStatus): RemoteStatusRow => ({
  id: status.id,
  actor_uri: status.actorUri,
  object_uri: status.objectUri,
  url: status.url ?? null,
  content_html: status.contentHtml,
  spoiler_text: status.spoilerText,
  visibility: Visibility.toParam(status.visibility),
  sensitive: status.sensitive ? 1 : 0,
  language: status.language.kind === "Present" ? status.language.value : null,
  published_at: status.publishedAt,
  edited_at: status.editedAt.kind === "Edited" ? status.editedAt.at : null,
  media_json: JSON.stringify(status.media),
  card_json: null,
  poll_json: status.poll.kind === "NoPoll" ? null : JSON.stringify(status.poll),
  quote_policy_json:
    status.quotePolicy.automatic.length === 0 && status.quotePolicy.manual.length === 0
      ? null
      : JSON.stringify(status.quotePolicy),
});

/**
 * The statement that writes a remote status row. `Replace` updates the row
 * its object URI holds (and inserts it when that row is gone). `Insert` is
 * for a URI that was read as free, and fails on a row stored there since.
 */
const remoteStatusRowStatement = (
  db: D1Database,
  status: RemoteStatus,
  inReplyTo: NoteReplyTo | undefined,
  write: "Insert" | "Replace",
): D1PreparedStatement => {
  const row = remoteStatusRowOf(status);
  const sql = write === "Insert" ? insertRemoteStatusSql : upsertRemoteStatusSql;
  return d1PrepareTyped(
    db,
    sql(
      row.id,
      row.actor_uri,
      row.object_uri,
      row.url,
      row.content_html,
      row.spoiler_text,
      row.visibility,
      row.sensitive,
      row.language,
      row.published_at,
      row.media_json,
      nowIso(),
      nowIso(),
      inReplyTo?.uri ?? null,
      row.edited_at,
      row.poll_json,
      row.quote_policy_json,
      inReplyTo?.localStatusId ?? null,
    ),
  );
};

const reads =
  (parse: (value: string) => Result<unknown, unknown>) =>
  (value: string): boolean =>
    parse(value).isOk();

/** An `edited_at` that reads: none (`NULL` or empty), or an instant. */
const EditedAtColumn = z
  .union([z.literal(""), z.string().refine(reads(IsoInstant.parse))])
  .nullable();

/**
 * The shape of a row that does not read as a status, with each column a
 * rewrite replaces falling back to `fill`'s when it does not read on its
 * own. A rewrite keeps the id, the author and the object URI, so they are
 * read as they are.
 */
const salvagedRowSchema = (fill: RemoteStatusRow): z.ZodType<RemoteStatusRow> => {
  const column = RemoteStatusRowSchema.shape;
  return z.object({
    id: column.id,
    actor_uri: column.actor_uri,
    object_uri: column.object_uri,
    url: z
      .union([z.url(), z.literal("")])
      .nullable()
      .catch(fill.url),
    content_html: column.content_html.catch(fill.content_html),
    spoiler_text: column.spoiler_text.catch(fill.spoiler_text),
    visibility: z.string().refine(reads(Visibility.fromParam)).catch(fill.visibility),
    sensitive: column.sensitive.catch(fill.sensitive),
    language: column.language.catch(fill.language),
    published_at: z.string().refine(reads(IsoInstant.parse)).catch(fill.published_at),
    // A date of the last edit that does not read is unknown, which the row
    // cannot say: it reads as none here, and `SalvagedRemoteStatus.edit` tells.
    edited_at: EditedAtColumn.catch(null),
    media_json: column.media_json.catch(fill.media_json),
    card_json: column.card_json.catch(null),
    poll_json: column.poll_json.catch(fill.poll_json),
    quote_policy_json: column.quote_policy_json.catch(fill.quote_policy_json),
  });
};

/** The columns a rewrite of a row replaces: the ones {@link salvageRemoteStatus} reads. */
const REWRITTEN_COLUMNS = [
  "url",
  "content_html",
  "spoiler_text",
  "visibility",
  "sensitive",
  "language",
  "published_at",
  "edited_at",
  "media_json",
  "poll_json",
  "quote_policy_json",
] as const;

/**
 * SQL for one text that differs between any two versions of
 * {@link REWRITTEN_COLUMNS}, whatever a column holds: each column's storage
 * class and its bytes in hex. The text is read with the row and bound back
 * to the guard, so it is ASCII: a column's own text does not survive that
 * trip when it is not UTF-8 or holds a NUL, and would never compare equal.
 */
const ROW_VERSION_SQL = sql.raw(
  REWRITTEN_COLUMNS.map(
    (column) => `typeof(${column}) || ':' || hex(CAST(${column} AS BLOB))`,
  ).join(" || ',' || "),
);

const VersionedRow = z.object({
  version: z.string(),
  edited_at: z.unknown(),
  updated_at: z.unknown(),
  poll_json: z.unknown(),
});

/**
 * What the row says of the last edit of its content. `Known` is an
 * `edited_at` that reads, which `status.editedAt` then holds. `Unknown` is
 * one that does not: the content may have been edited at any time up to
 * `writtenAt`, when this server last wrote the row (`updated_at`), which is
 * absent when that does not read either.
 */
export type SalvagedEdit =
  | Readonly<{ kind: "Known" }>
  | Readonly<{ kind: "Unknown"; writtenAt: IsoInstant | undefined }>;

/**
 * What a rewrite of a row that does not read starts from. `status` is what
 * the row holds once the columns that do not read are filled; its `editedAt`
 * is none when `edit` is `Unknown`. `pollFilled` says its poll is the
 * document's, as the stored `poll_json` does not read as a column: the tally
 * the row held is then unknown. `version` names the stored columns it was
 * read from ({@link ROW_VERSION_SQL}), so the rewrite replaces that row and
 * no other ({@link overwriteRemoteStatus}).
 */
export type SalvagedRemoteStatus = Readonly<{
  status: RemoteStatus;
  edit: SalvagedEdit;
  pollFilled: boolean;
  version: string;
}>;

/**
 * When the row was last written, from its `updated_at`. Most writers store an
 * instant. A card write stored SQLite's `CURRENT_TIMESTAMP` until it was
 * changed to do the same ('YYYY-MM-DD HH:MM:SS', in UTC), and rows written
 * then still hold it.
 */
const writtenAt = (updatedAt: unknown): IsoInstant | undefined => {
  if (typeof updatedAt !== "string") {
    return undefined;
  }
  const sqlite = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(updatedAt);
  return IsoInstant.parse(sqlite ? `${sqlite[1]}T${sqlite[2]}Z` : updatedAt).unwrapOr(undefined);
};

const salvagedEdit = (row: z.infer<typeof VersionedRow>): SalvagedEdit =>
  EditedAtColumn.safeParse(row.edited_at).success
    ? { kind: "Known" }
    : { kind: "Unknown", writtenAt: writtenAt(row.updated_at) };

/**
 * The status the row of `id` holds once the columns that do not read are
 * taken from `fill`, the note as its author delivers it: what a rewrite of
 * the row starts from, where every column that reads on its own is still the
 * stored one. `undefined` when the row is gone, or does not read even so:
 * the fault is then in a column a rewrite keeps.
 */
export const salvageRemoteStatus = async (
  db: D1Database,
  id: string,
  fill: RemoteStatus,
): Promise<Result<SalvagedRemoteStatus | undefined, RepositoryError>> => {
  const queried = await runD1(() =>
    d1PrepareTyped(
      db,
      sql`SELECT *, ${ROW_VERSION_SQL} AS version FROM remote_statuses WHERE id = ${id}`,
    ).first(),
  );
  if (queried.isErr()) {
    return err(queried.error);
  }
  const versioned = schemaResult(VersionedRow)(queried.value);
  const row = schemaResult(salvagedRowSchema(remoteStatusRowOf(fill)))(queried.value);
  const status = row.isOk() ? remoteStatusFromRow(row.value).unwrapOr(undefined) : undefined;
  return ok(
    status && versioned.isOk()
      ? {
          status,
          edit: salvagedEdit(versioned.value),
          pollFilled: !RemoteStatusRowSchema.shape.poll_json.safeParse(versioned.value.poll_json)
            .success,
          version: versioned.value.version,
        }
      : undefined,
  );
};

/**
 * The statement that settles the local votes on a remote poll when `after`
 * carries a tally `before` did not: a changed tally is the author's count of
 * every vote it has seen, ours included. It runs with the write of the row,
 * as a retry reads the new tally as stored.
 */
const pollSettlement = (
  db: D1Database,
  before: RemoteStatus,
  after: RemoteStatus,
): D1PreparedStatement[] =>
  after.poll.kind !== "NoPoll" && JSON.stringify(before.poll) !== JSON.stringify(after.poll)
    ? [settleRemotePollVotesStatement(db, before.id)]
    : [];

/** Retries for a new remote status whose generated id is already taken. */
const ID_COLLISION_RETRIES = 4;

const isIdCollision = (error: unknown): boolean =>
  error instanceof Error && /UNIQUE constraint failed: remote_statuses\.id/.test(error.message);

/** The batch was refused by `refuseBuriedRemoteStatus.sql`: the author deleted the status. */
const isBuried = (error: unknown): boolean =>
  error instanceof Error &&
  /NOT NULL constraint failed: remote_status_tombstones\.actor_uri/.test(error.message);

const isObjectUriTaken = (error: unknown): boolean =>
  error instanceof Error &&
  /UNIQUE constraint failed: remote_statuses\.object_uri/.test(error.message);

/** What the caller just read at an object URI: the cached status, or `undefined` for none. */
export type KnownRemoteStatus = Readonly<{
  objectUri: string;
  row: RemoteStatus | undefined;
}>;

/**
 * The statement that records a fetch of the poll of a remote status, as an
 * `Update` that carries a poll does in Mastodon (`update_poll!`).
 */
export const markRemotePollFetchedStatement = (
  db: D1Database,
  statusId: string,
): D1PreparedStatement => d1PrepareTyped(db, markRemotePollFetchedSql(nowIso(), statusId));

/**
 * Store a remote status, or update the one cached at its object URI. It
 * gives `undefined` when it wrote nothing, as the URI holds a row that is
 * not this write's to replace. One is another actor's note: only its author
 * rewrites a note. The other is a row that another delivery stored after the
 * URI was read as free: this write was computed for a new note, with no
 * guard against the version it would replace, so the batch fails on the
 * unique URI and leaves that row, its tags and its marker as they are.
 */
export const upsertRemoteStatus = async (
  db: D1Database,
  status: RemoteStatus,
  /** The note's hashtags (`noteHashtags`), which replace the ones stored. */
  tags: ReadonlyArray<string>,
  /** The note's `inReplyTo`, kept to link the note to its parent. */
  inReplyTo?: NoteReplyTo,
  /** The caller's read of this URI, which spares reading it again. */
  known?: KnownRemoteStatus,
  /** Writes that commit or fail with the row, run before it. */
  alongside: ReadonlyArray<D1PreparedStatement> = [],
  /**
   * Writes that commit or fail with the row, run after it, as they refer to
   * it. Each is built from the id the row is stored under, which is not
   * `status.id` for a row that exists or a new one whose id was taken.
   */
  after: ReadonlyArray<(id: string) => D1PreparedStatement> = [],
): Promise<Result<RemoteStatus | undefined, RepositoryError>> => {
  const existing =
    known?.objectUri === status.objectUri
      ? ok(known.row)
      : await findRemoteStatusByObjectUri(db, status.objectUri);
  if (existing.isErr()) {
    return err(existing.error);
  }
  if (existing.value && existing.value.actorUri !== status.actorUri) {
    return ok(undefined);
  }
  let persisted = existing.value
    ? { ...status, id: existing.value.id, kind: "RemoteNote" as const }
    : status;
  const settled = existing.value ? pollSettlement(db, existing.value, persisted) : [];
  // A row replaced since it was read (another `Update` was applied meanwhile)
  // fails the batch: this write was computed from a version that is gone, and
  // would undo the other. The sender's redelivery reads the row again.
  const unreplaced = existing.value
    ? [
        d1PrepareTyped(
          db,
          refuseReplacedRemoteStatusSql(
            existing.value.id,
            existing.value.editedAt.kind === "Edited" ? existing.value.editedAt.at : null,
          ),
        ),
      ]
    : [];
  const written = await runD1(async () => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        // One transaction: a note is never stored without its tags, so a
        // delivery that failed here is processed again as if it never ran.
        // The row comes first (the tag index holds a foreign key to it).
        await db.batch([
          d1PrepareTyped(db, refuseBuriedRemoteStatusSql(persisted.objectUri)),
          ...unreplaced,
          ...alongside,
          remoteStatusRowStatement(db, persisted, inReplyTo, existing.value ? "Replace" : "Insert"),
          ...remoteSearchDocumentStatements(db, persisted),
          ...remoteStatusTagStatements(db, persisted.id, persisted.visibility, tags),
          ...settled,
          ...after.map((statement) => statement(persisted.id)),
        ]);
        return persisted;
      } catch (error) {
        // A status its author deleted is not stored again (`tombstone_exists?`).
        if (isBuried(error)) {
          return undefined;
        }
        if (existing.value) {
          throw error;
        }
        if (isObjectUriTaken(error)) {
          return undefined;
        }
        // A new row whose id another isolate already stored (same instant, same
        // random low bits): retry at the same instant with new random low bits.
        if (attempt >= ID_COLLISION_RETRIES || !isIdCollision(error)) {
          throw error;
        }
        const rerolled = StatusId.parse(rerollEntityId(persisted.id));
        if (rerolled.isErr()) {
          throw error;
        }
        persisted = { ...persisted, id: rerolled.value };
      }
    }
  });
  if (written.isErr()) {
    return err(written.error);
  }
  return ok(written.value);
};

/**
 * Replace the row of `status.id`, which did not read as a status, with
 * `status` and its tags, in one batch. `before` is what the row still held
 * ({@link salvageRemoteStatus}). The upsert keeps a stored `edited_at` when
 * the status has none, so it is cleared first.
 *
 * The batch fails when the row is no longer the one `before` was read from:
 * another delivery replaced it meanwhile, and this write, computed from the
 * row that is gone, would undo that one. It is the guard of
 * `refuseReplacedRemoteStatus.sql`, which names the `edited_at` of a row that
 * reads. A row that does not read may hold none to name, and two rewrites of
 * it may leave the same one, so this guard names every column the rewrite
 * replaces. The sender's redelivery reads the row again.
 *
 * The local votes are settled when the tally is new, as for a row that
 * reads. When the stored poll did not read (`before.pollFilled`), the tally
 * the row held is unknown and `before` holds the document's, which would
 * compare as unchanged: the votes are then settled whenever the status has a
 * poll, as the counts written are the author's and nothing says they were
 * stored before.
 */
export const overwriteRemoteStatus = async (
  db: D1Database,
  before: SalvagedRemoteStatus,
  status: RemoteStatus,
  tags: ReadonlyArray<string>,
): Promise<Result<void, RepositoryError>> => {
  const written = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      sql`INSERT INTO remote_status_edits (id, status_id, snapshot_json, created_at)
         SELECT 'refused', NULL, '', '' FROM remote_statuses
         WHERE id = ${status.id} AND ${ROW_VERSION_SQL} IS NOT ${before.version}`,
    ),
    d1PrepareTyped(
      db,
      qb
        .update(t.remoteStatuses)
        .set({ editedAt: null })
        .where(
          and(eq(t.remoteStatuses.id, status.id), eq(t.remoteStatuses.actorUri, status.actorUri)),
        ),
    ),
    remoteStatusRowStatement(db, status, undefined, "Replace"),
    ...remoteSearchDocumentStatements(db, status),
    ...remoteStatusTagStatements(db, status.id, status.visibility, tags),
    ...(before.pollFilled && status.poll.kind !== "NoPoll"
      ? [settleRemotePollVotesStatement(db, status.id)]
      : pollSettlement(db, before.status, status)),
  ]);
  return written.map(() => undefined);
};

/** Cached remote statuses' ids and authors, keyed by object URI. */
export const findRemoteStatusRefsByObjectUris = async (
  db: D1Database,
  objectUris: ReadonlyArray<string>,
): Promise<
  Result<ReadonlyMap<string, Readonly<{ id: string; actorUri: string }>>, RepositoryError>
> => {
  const unique = [...new Set(objectUris)];
  if (unique.length === 0) {
    return ok(new Map());
  }
  const rows = await runD1(async () =>
    queryTyped(
      db,
      findRemoteStatusRefsByObjectUrisSql(jsonStringArray(unique)),
      IdObjectUriActorUriRow,
    ),
  );
  return rows.isErr()
    ? err(rows.error)
    : ok(
        new Map(rows.value.map((row) => [row.object_uri, { id: row.id, actorUri: row.actor_uri }])),
      );
};

/** How many remote statuses one pass of the tag backfill reads. */
const REMOTE_TAG_BACKFILL_PAGE = 100;

export type RemoteTagBackfillPage = Readonly<{
  /** Statuses read in this pass. */
  scanned: number;
  /** Whether another pass should follow. */
  chained: boolean;
}>;

/**
 * One pass of the remote tag backfill: index a page of the remote statuses
 * marked `tags_indexed = 0` under the hashtags their stored HTML reads as
 * (the note's `tag` is not kept), newest first, and mark them indexed. The
 * page is one batch of four statements, each of which
 * skips a status a delivery has indexed since the page was read. Another
 * pass follows a full page that indexed something: a full page that indexed
 * nothing would be read again as it is.
 */
export const indexMissingRemoteTags = async (
  db: D1Database,
  pageSize: number = REMOTE_TAG_BACKFILL_PAGE,
): Promise<Result<RemoteTagBackfillPage, RepositoryError>> => {
  const rows = await runD1(async () =>
    queryTyped(db, listUnindexedRemoteStatusesSql(pageSize), UnindexedRemoteStatusRow),
  );
  if (rows.isErr()) {
    return err(rows.error);
  }
  if (rows.value.length === 0) {
    return ok({ scanned: 0, chained: false });
  }
  const entries = rows.value.flatMap((row) => {
    const tags = htmlHashtags(row.content_html);
    return tags.length === 0 ? [] : [{ row, tags }];
  });
  const entriesJson = (of: typeof entries): string =>
    JSON.stringify(of.map(({ row, tags }) => [row.id, tags]));
  const idsJson = jsonStringArray(rows.value.map((row) => row.id));
  const indexed = await runD1Batch(db, [
    d1PrepareTyped(db, deleteUnindexedRemoteStatusTagsSql(idsJson)),
    d1PrepareTyped(db, insertUnindexedRemoteStatusTagsSql(entriesJson(entries))),
    d1PrepareTyped(
      db,
      insertUnindexedRemoteTagNamesSql(
        entriesJson(
          entries.filter(
            ({ row }) =>
              // An unreadable visibility keeps the names out of search, as a direct note's.
              !Visibility.isRestricted(
                Visibility.fromParam(row.visibility).unwrapOr(Visibility.Direct),
              ),
          ),
        ),
      ),
    ),
    d1PrepareTyped(db, markRemoteStatusesTagsIndexedSql(idsJson)),
  ]);
  if (indexed.isErr()) {
    return err(indexed.error);
  }
  const marked = (indexed.value.at(-1)?.results ?? []).length;
  return ok({
    scanned: rows.value.length,
    chained: rows.value.length === pageSize && marked > 0,
  });
};

/**
 * Delete a cached remote status, only when `actorUri` (the Delete's signer)
 * wrote it. The local boosts of it go with it, and are returned.
 */
export const deleteRemoteStatusByObjectUri = async (
  db: D1Database,
  objectUri: string,
  actorUri: string,
): Promise<Result<RemovedRemoteStatus | undefined, RepositoryError>> => {
  const batched = await runD1Batch(db, [
    d1PrepareTyped(db, listLocalBoostsOfRemoteObjectSql(objectUri, actorUri)),
    d1PrepareTyped(db, deleteRemoteStatusByObjectUriSql(objectUri, actorUri)),
  ]);
  if (batched.isErr()) {
    return err(batched.error);
  }
  const [boosts, deleted] = batched.value;
  const row = parseRows(DeletedRemoteStatusRowSchema, deleted?.results)[0];
  return ok(
    row
      ? {
          id: row.id,
          public: row.visibility === "public",
          boosts: removedBoostsFromRows(boosts?.results),
        }
      : undefined,
  );
};

const DeletedRemoteStatusRowSchema = z.object({ id: z.string().min(1), visibility: z.string() });

/** Delete a cached remote status by id, only when `actorUri` wrote it. */
export const deleteRemoteStatusById = async (
  db: D1Database,
  id: string,
  actorUri: string,
): Promise<Result<RemovedRemoteStatus | undefined, RepositoryError>> => {
  // The local boosts of it go with it (the FK cascade); read them first so their streams hear it.
  const batched = await runD1Batch(db, [
    d1PrepareTyped(
      db,
      qb
        .select({ id: t.statuses.id, account_id: t.statuses.accountId })
        .from(t.statuses)
        .innerJoin(t.remoteStatuses, eq(t.remoteStatuses.id, t.statuses.reblogOfRemoteId))
        .where(
          and(
            eq(t.remoteStatuses.id, id),
            eq(t.remoteStatuses.actorUri, actorUri),
            eq(t.statuses.kind, literal("LocalReblog")),
          ),
        ),
    ),
    d1PrepareTyped(
      db,
      qb
        .delete(t.remoteStatuses)
        .where(and(eq(t.remoteStatuses.id, id), eq(t.remoteStatuses.actorUri, actorUri)))
        .returning({ id: t.remoteStatuses.id, visibility: t.remoteStatuses.visibility }),
    ),
  ]);
  if (batched.isErr()) {
    return err(batched.error);
  }
  const [boosts, deleted] = batched.value;
  const row = parseRows(DeletedRemoteStatusRowSchema, deleted?.results)[0];
  return ok(
    row
      ? {
          id: row.id,
          public: row.visibility === "public",
          boosts: removedBoostsFromRows(boosts?.results),
        }
      : undefined,
  );
};

/** Set a cached remote status's sensitive flag. The status's visibility, or `undefined` when `actorUri` wrote no such status. */
export const setRemoteStatusSensitive = async (
  db: D1Database,
  id: string,
  actorUri: string,
  sensitive: boolean,
): Promise<Result<Readonly<{ public: boolean }> | undefined, RepositoryError>> =>
  runD1(async () => {
    const found = await d1PrepareTyped(
      db,
      qb
        .update(t.remoteStatuses)
        .set({ sensitive: sensitive ? 1 : 0 })
        .where(and(eq(t.remoteStatuses.id, id), eq(t.remoteStatuses.actorUri, actorUri)))
        .returning({ visibility: t.remoteStatuses.visibility }),
    ).first();
    const row = parseRows(VisibilityRow, [found])[0];
    return row ? { public: row.visibility === "public" } : undefined;
  });

// Module-init compile so Workers startup `new Function` installs fast paths before requests.
warmSchemas([RemoteStatusRowSchema]);
