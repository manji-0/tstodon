import type { ApiAdminCustomEmojiJSON } from "@tstodon/api";
import { ok, type Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { runD1, type RepositoryError } from "./d1";
import { customEmojiJson, type CustomEmoji, type UploadedCustomEmoji } from "./emoji";
import type { Statement } from "./db/builder";
import {
  deleteCustomEmoji as deleteCustomEmojiSql,
  findCustomEmojiById as findCustomEmojiByIdSql,
  findCustomEmojiByShortcode as findCustomEmojiByShortcodeSql,
  insertCustomEmoji as insertCustomEmojiSql,
  listCustomEmojiRows as listCustomEmojiRowsSql,
  replaceCustomEmojiImage as replaceCustomEmojiImageSql,
  setCustomEmojiDisabled as setCustomEmojiDisabledSql,
  updateCustomEmojiAttributes as updateCustomEmojiAttributesSql,
} from "./db/queries/custom-emojis";
import { customEmojis as configuredCustomEmojis } from "./runtime-config";
import { databaseBinding } from "./read-batching";
import { queryTyped, runTyped } from "./typed-sql";

const IdRow = z.object({ id: z.string() });
const ObjectKeyRow = z.object({ object_key: z.string() });

/**
 * `updated_at` as Rails' `iso8601` writes Mastodon's: UTC, to the second. A
 * row inserted without one holds SQLite's `CURRENT_TIMESTAMP`, UTC as well.
 */
const UpdatedAt = z.string().transform((at, ctx) => {
  const milliseconds = Date.parse(at.includes("T") ? at : `${at.replace(" ", "T")}Z`);
  if (Number.isNaN(milliseconds)) {
    ctx.issues.push({ code: "custom", message: "not a calendar instant", input: at });
    return z.NEVER;
  }
  return new Date(milliseconds).toISOString().replace(/\.\d{3}Z$/, "Z");
});

export const CustomEmojiRowSchema = z.object({
  id: z.string().min(1),
  shortcode: z.string().min(1),
  object_key: z.string().min(1),
  content_type: z.string().min(1),
  visible_in_picker: z.number(),
  category: z.string().nullable(),
  updated_at: UpdatedAt,
  disabled: z.number(),
});

export type CustomEmojiRow = z.infer<typeof CustomEmojiRowSchema>;

const objectUrl = (mediaPublicBaseUrl: string, objectKey: string): string =>
  `${mediaPublicBaseUrl.replace(/\/$/, "")}/${objectKey}`;

export const customEmojiFromRow = (
  row: CustomEmojiRow,
  mediaPublicBaseUrl: string,
): UploadedCustomEmoji => {
  const url = objectUrl(mediaPublicBaseUrl, row.object_key);
  const emoji: UploadedCustomEmoji = {
    shortcode: row.shortcode,
    url,
    static_url: url,
    visible_in_picker: row.visible_in_picker !== 0,
    source: {
      kind: "Uploaded",
      id: row.id,
      updatedAt: row.updated_at,
      contentType: row.content_type,
    },
  };
  return row.category ? { ...emoji, category: row.category } : emoji;
};

export const adminCustomEmojiJson = (
  row: CustomEmojiRow,
  mediaPublicBaseUrl: string,
): ApiAdminCustomEmojiJSON => ({
  id: row.id,
  ...customEmojiJson(customEmojiFromRow(row, mediaPublicBaseUrl)),
});

export const listCustomEmojiRows = async (
  db: D1Database,
): Promise<Result<CustomEmojiRow[], RepositoryError>> =>
  runD1(async () => {
    return queryTyped(db, listCustomEmojiRowsSql(), CustomEmojiRowSchema);
  });

/**
 * How long one isolate reuses the rows `loadCustomEmojis` read: every status
 * and account render needs them, and they change only on admin edits. A
 * write through this module clears the copy at once in its own isolate;
 * other isolates see it within this window.
 */
const CUSTOM_EMOJI_CACHE_TTL_MS = 60_000;

let cachedRows: Readonly<{ db: D1Database; expiresAt: number; rows: CustomEmojiRow[] }> | undefined;

const cachedCustomEmojiRows = async (
  db: D1Database,
): Promise<Result<CustomEmojiRow[], RepositoryError>> => {
  const now = Date.now();
  if (cachedRows && cachedRows.db === databaseBinding(db) && cachedRows.expiresAt > now) {
    return ok(cachedRows.rows);
  }
  const rows = await listCustomEmojiRows(db);
  if (rows.isOk()) {
    cachedRows = {
      db: databaseBinding(db),
      expiresAt: now + CUSTOM_EMOJI_CACHE_TTL_MS,
      rows: rows.value,
    };
  }
  return rows;
};

/** Run a write, then drop this isolate's copy of the rows. */
const thenForgetRows = async <T>(
  write: Promise<Result<T, RepositoryError>>,
): Promise<Result<T, RepositoryError>> => {
  const result = await write;
  cachedRows = undefined;
  return result;
};

const findOne = async (
  db: D1Database,
  statement: Statement,
): Promise<Result<CustomEmojiRow | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, statement, CustomEmojiRowSchema);
    return rows[0];
  });

export const findCustomEmojiRowById = async (
  db: D1Database,
  id: string,
): Promise<Result<CustomEmojiRow | undefined, RepositoryError>> =>
  findOne(db, findCustomEmojiByIdSql(id));

export const findCustomEmojiRowByShortcode = async (
  db: D1Database,
  shortcode: string,
): Promise<Result<CustomEmojiRow | undefined, RepositoryError>> =>
  findOne(db, findCustomEmojiByShortcodeSql(shortcode));

export const insertCustomEmoji = async (
  db: D1Database,
  input: {
    id: string;
    shortcode: string;
    objectKey: string;
    contentType: string;
    /** The byte size of the stored image. */
    imageFileSize: number;
    visibleInPicker: boolean;
    category: string | null;
  },
): Promise<Result<void, RepositoryError>> =>
  thenForgetRows(
    runD1(async () => {
      await runTyped(
        db,
        insertCustomEmojiSql(
          input.id,
          input.shortcode,
          input.objectKey,
          input.contentType,
          input.visibleInPicker ? 1 : 0,
          input.category,
          nowIso(),
          input.imageFileSize,
        ),
      );
    }),
  );

export const updateCustomEmojiAttributes = async (
  db: D1Database,
  id: string,
  visibleInPicker: boolean,
  category: string | null,
): Promise<Result<boolean, RepositoryError>> =>
  thenForgetRows(
    runD1(async () => {
      const rows = await queryTyped(
        db,
        updateCustomEmojiAttributesSql(id, visibleInPicker ? 1 : 0, category, nowIso()),
        IdRow,
      );
      return rows.length > 0;
    }),
  );

export const replaceCustomEmojiImage = async (
  db: D1Database,
  id: string,
  objectKey: string,
  contentType: string,
  imageFileSize: number,
): Promise<Result<boolean, RepositoryError>> =>
  thenForgetRows(
    runD1(async () => {
      const rows = await queryTyped(
        db,
        replaceCustomEmojiImageSql(id, objectKey, contentType, nowIso(), imageFileSize),
        IdRow,
      );
      return rows.length > 0;
    }),
  );

/** Disable or enable an emoji, as `disable!` and `enable!`; `false` when there is no such emoji. */
export const setCustomEmojiDisabled = async (
  db: D1Database,
  id: string,
  disabled: boolean,
): Promise<Result<boolean, RepositoryError>> =>
  thenForgetRows(
    runD1(async () => {
      const rows = await queryTyped(
        db,
        setCustomEmojiDisabledSql(id, disabled ? 1 : 0, nowIso()),
        IdRow,
      );
      return rows.length > 0;
    }),
  );

/** Delete a custom emoji, returning its object key so the caller can drop the image. */
export const deleteCustomEmoji = async (
  db: D1Database,
  id: string,
): Promise<Result<string | undefined, RepositoryError>> =>
  thenForgetRows(
    runD1(async () => {
      const rows = await queryTyped(db, deleteCustomEmojiSql(id), ObjectKeyRow);
      return rows[0]?.object_key;
    }),
  );

/**
 * Custom emojis for this instance: the `CUSTOM_EMOJIS` var plus admin-managed
 * rows (a row with the same shortcode wins). A disabled row hides its
 * shortcode, as Mastodon's `CustomEmoji.enabled`: no list, post or document
 * shows it. A DB failure degrades to config.
 */
export const loadCustomEmojis = async (
  env: Env,
  mediaPublicBaseUrl: string,
): Promise<ReadonlyArray<CustomEmoji>> => {
  const rows = await cachedCustomEmojiRows(env.DB);
  const byShortcode = new Map<string, CustomEmoji>(
    configuredCustomEmojis(env).map((emoji): [string, CustomEmoji] => [
      emoji.shortcode.toLowerCase(),
      emoji,
    ]),
  );
  for (const row of rows.isOk() ? rows.value : []) {
    const key = row.shortcode.toLowerCase();
    if (row.disabled === 0) {
      byShortcode.set(key, customEmojiFromRow(row, mediaPublicBaseUrl));
    } else {
      byShortcode.delete(key);
    }
  }
  return [...byShortcode.values()];
};

/** Normalize an admin-supplied shortcode: drop colons, lowercase. */
export const normalizeShortcode = (raw: string): string =>
  raw.trim().replace(/^:/, "").replace(/:$/, "").toLowerCase();

export const isValidShortcode = (shortcode: string): boolean => /^[a-z0-9_]+$/.test(shortcode);
