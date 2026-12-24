import { eq, or, type SQL, sql } from "drizzle-orm";
import { qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import type { Hostname } from "@tstodon/domain";
import type { Result } from "neverthrow";
import { z } from "zod";
import { parseRows, runD1, type RepositoryError } from "./d1";

/**
 * The admin's side of the remote custom emoji (`remote_custom_emojis`), as
 * Mastodon v4.7.5's `/admin/custom_emojis` lists and changes them:
 * `CustomEmojiFilter` with `remote` or `by_domain` and `shortcode`, in
 * `CustomEmoji.alphabetic` order (domain, then shortcode), and the batch
 * `enable`, `disable`, `copy` and `delete` actions (`Form::CustomEmojiBatch`).
 */

/** One remote emoji, named by its account domain and its shortcode as written. */
export type RemoteEmojiKey = Readonly<{ domain: string; shortcode: string }>;

export type RemoteEmojiEntry = RemoteEmojiKey & Readonly<{ imageUrl: string; disabled: boolean }>;

/** `by_domain` (the account domain, as written) and `shortcode` (a part of it). */
export type RemoteEmojiFilter = Readonly<{ domain: string; shortcode: string }>;

/** Kaminari's default page, which Mastodon's list uses. */
export const REMOTE_EMOJI_PAGE = 25;

/** The most a batch changes at once; a page lists far fewer. */
const MAX_BATCH = 100;

const Row = z.object({
  domain: z.string(),
  shortcode: z.string(),
  image_url: z.string(),
  disabled: z.number(),
});

const entryOf = (row: z.infer<typeof Row>): RemoteEmojiEntry => ({
  domain: row.domain,
  shortcode: row.shortcode,
  imageUrl: row.image_url,
  disabled: row.disabled !== 0,
});

const COLUMNS = sql`SELECT domain, shortcode, image_url, disabled FROM remote_custom_emojis`;
const matches = (pattern: string | null): SQL =>
  sql`(${pattern} IS NULL OR shortcode LIKE ${pattern} ESCAPE '\\')`;

/** A page of every domain's emoji after `after`, `pattern` a shortcode pattern, `limit` rows. */
export const remoteEmojiPageSql = (
  after: RemoteEmojiKey,
  pattern: string | null,
  limit: number,
): SQL => sql`${COLUMNS} WHERE (domain, shortcode) > (${after.domain}, ${after.shortcode}) AND ${matches(pattern)}
  ORDER BY domain, shortcode LIMIT ${limit}`;

/** A page of `domain`'s emoji after shortcode `after`, `pattern` a shortcode pattern, `limit` rows. */
export const remoteEmojiDomainPageSql = (
  domain: string,
  after: string,
  pattern: string | null,
  limit: number,
): SQL => sql`${COLUMNS} WHERE domain = ${domain} AND shortcode > ${after} AND ${matches(pattern)}
  ORDER BY shortcode LIMIT ${limit}`;

/** `value` as a `LIKE` pattern that matches it anywhere, as `sanitize_sql_like`. */
const containing = (value: string): string => `%${value.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * The remote emoji `filter` lists after `after` (from the start when
 * undefined), a page of {@link REMOTE_EMOJI_PAGE}, and the key the next page
 * starts after when there is one. Each page walks the primary key from
 * `after`: within the domain when `filter` names one.
 */
export const pageRemoteCustomEmojis = (
  db: D1Database,
  filter: RemoteEmojiFilter,
  after: RemoteEmojiKey | undefined,
): Promise<
  Result<
    Readonly<{ entries: ReadonlyArray<RemoteEmojiEntry>; next: RemoteEmojiKey | undefined }>,
    RepositoryError
  >
> =>
  runD1(async () => {
    const pattern = filter.shortcode === "" ? null : containing(filter.shortcode);
    const statement = d1PrepareTyped(
      db,
      filter.domain === ""
        ? remoteEmojiPageSql(
            { domain: after?.domain ?? "", shortcode: after?.shortcode ?? "" },
            pattern,
            REMOTE_EMOJI_PAGE + 1,
          )
        : remoteEmojiDomainPageSql(
            filter.domain,
            after?.domain === filter.domain ? after.shortcode : "",
            pattern,
            REMOTE_EMOJI_PAGE + 1,
          ),
    );
    const rows = parseRows(Row, (await statement.all()).results);
    const entries = rows.slice(0, REMOTE_EMOJI_PAGE).map(entryOf);
    const last = entries.at(-1);
    return {
      entries,
      next:
        rows.length > REMOTE_EMOJI_PAGE && last !== undefined
          ? { domain: last.domain, shortcode: last.shortcode }
          : undefined,
    };
  });

/** The rows `keysJson` names, a JSON array of `[domain, shortcode]` pairs. */
const named = (keysJson: string): SQL => sql`(domain, shortcode) IN (
  SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${keysJson})
)`;

/** `keys` as {@link named} binds them, the first {@link MAX_BATCH}. */
const namedKeys = (keys: ReadonlyArray<RemoteEmojiKey>): string =>
  JSON.stringify(keys.slice(0, MAX_BATCH).map((key) => [key.domain, key.shortcode]));

/**
 * Disable or enable the remote emoji `keys` names, as `disable!` and
 * `enable!` set `disabled`; one that is not held is skipped.
 */
export const setRemoteCustomEmojisDisabled = (
  db: D1Database,
  keys: ReadonlyArray<RemoteEmojiKey>,
  disabled: boolean,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      sql`UPDATE remote_custom_emojis SET disabled = ${disabled ? 1 : 0} WHERE ${named(namedKeys(keys))}`,
    ).run();
  });

/** The remote emoji `keys` names that are held, as `Form::CustomEmojiBatch#custom_emojis` finds them. */
export const findRemoteCustomEmojis = (
  db: D1Database,
  keys: ReadonlyArray<RemoteEmojiKey>,
): Promise<Result<ReadonlyArray<RemoteEmojiEntry>, RepositoryError>> =>
  runD1(async () =>
    parseRows(
      Row,
      (await d1PrepareTyped(db, sql`${COLUMNS} WHERE ${named(namedKeys(keys))}`).all()).results,
    ).map(entryOf),
  );

/**
 * Delete the remote emoji `keys` names, as `delete!` destroys them. A post or
 * profile that writes one shows its shortcode as text, since emoji are read
 * when they are rendered, until a document that declares it stores it again.
 */
export const deleteRemoteCustomEmojis = (
  db: D1Database,
  keys: ReadonlyArray<RemoteEmojiKey>,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      sql`DELETE FROM remote_custom_emojis WHERE ${named(namedKeys(keys))}`,
    ).run();
  });

/**
 * Delete the emoji of `host` and its subdomains, as Mastodon's
 * `ClearDomainMediaService#clear_emojos!` (a block that rejects media) and
 * `PurgeCustomEmojiWorker` (a suspension) delete them
 * (`CustomEmoji.by_domain_and_subdomains`).
 */
export const deleteRemoteCustomEmojisOfDomain = (
  db: D1Database,
  host: Hostname,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      qb
        .delete(t.remoteCustomEmojis)
        .where(
          or(
            eq(t.remoteCustomEmojis.domain, host),
            sql`substr(${t.remoteCustomEmojis.domain}, -length(${host}) - 1) = '.' || ${host}`,
          ),
        ),
    ).run();
  });
