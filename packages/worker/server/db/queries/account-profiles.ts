import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const findAccountProfile = statement<[accountId: string]>((accountId) =>
  qb
    .select({
      account_id: t.accountProfiles.accountId,
      note: t.accountProfiles.note,
      fields_json: t.accountProfiles.fieldsJson,
      bot: t.accountProfiles.bot,
      discoverable: t.accountProfiles.discoverable,
      indexable: t.accountProfiles.indexable,
      hide_collections: t.accountProfiles.hideCollections,
      avatar_object_key: t.accountProfiles.avatarObjectKey,
      avatar_content_type: t.accountProfiles.avatarContentType,
      header_object_key: t.accountProfiles.headerObjectKey,
      header_content_type: t.accountProfiles.headerContentType,
    })
    .from(t.accountProfiles)
    .where(eq(t.accountProfiles.accountId, accountId)),
);

export const listAccountProfiles = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      account_id: t.accountProfiles.accountId,
      note: t.accountProfiles.note,
      fields_json: t.accountProfiles.fieldsJson,
      bot: t.accountProfiles.bot,
      discoverable: t.accountProfiles.discoverable,
      indexable: t.accountProfiles.indexable,
      hide_collections: t.accountProfiles.hideCollections,
      avatar_object_key: t.accountProfiles.avatarObjectKey,
      avatar_content_type: t.accountProfiles.avatarContentType,
      header_object_key: t.accountProfiles.headerObjectKey,
      header_content_type: t.accountProfiles.headerContentType,
    })
    .from(t.accountProfiles)
    .where(inJsonList(t.accountProfiles.accountId, idsJson)),
);

/**
 * Only while the field still holds the value that was checked.
 */
export const markLocalProfileFieldVerified = statement<
  [verifiedAt: string, accountId: string, fieldIndex: number, value: string]
>((verifiedAt, accountId, fieldIndex, value) =>
  qb
    .update(t.accountProfiles)
    .set({
      fieldsJson: sql`json_set(${t.accountProfiles.fieldsJson}, '$[' || CAST(${fieldIndex} AS INTEGER) || '].verifiedAt', ${verifiedAt})`,
    })
    .where(
      and(
        eq(t.accountProfiles.accountId, accountId),
        sql`json_extract(${t.accountProfiles.fieldsJson}, '$[' || CAST(${fieldIndex} AS INTEGER) || '].value') = ${value}`,
      ),
    ),
);

export const upsertAccountProfile = statement<
  [
    accountId: string,
    note: string,
    fieldsJson: string,
    bot: number,
    discoverable: number,
    indexable: number,
    hideCollections: number,
    avatarObjectKey: string | null,
    avatarContentType: string | null,
    headerObjectKey: string | null,
    headerContentType: string | null,
    now: string,
    avatarFileSize: number | null,
    headerFileSize: number | null,
  ]
>(
  (
    accountId,
    note,
    fieldsJson,
    bot,
    discoverable,
    indexable,
    hideCollections,
    avatarObjectKey,
    avatarContentType,
    headerObjectKey,
    headerContentType,
    now,
    avatarFileSize,
    headerFileSize,
  ) => sql`INSERT INTO ${t.accountProfiles} (
  account_id, note, fields_json, bot, discoverable, indexable, hide_collections,
  avatar_object_key, avatar_content_type, header_object_key, header_content_type, updated_at,
  avatar_file_size, header_file_size
) VALUES (
  ${accountId}, ${note}, ${fieldsJson}, ${bot}, ${discoverable}, ${indexable}, ${hideCollections}, ${avatarObjectKey}, ${avatarContentType}, ${headerObjectKey}, ${headerContentType}, ${now},
  CASE WHEN ${avatarObjectKey} IS NULL THEN NULL ELSE ${avatarFileSize} END, CASE WHEN ${headerObjectKey} IS NULL THEN NULL ELSE ${headerFileSize} END
)
ON CONFLICT(account_id) DO UPDATE SET
  note = ${note}, fields_json = ${fieldsJson}, bot = ${bot}, discoverable = ${discoverable},
  indexable = ${indexable}, hide_collections = ${hideCollections},
  avatar_object_key = ${avatarObjectKey}, avatar_content_type = ${avatarContentType},
  header_object_key = ${headerObjectKey}, header_content_type = ${headerContentType}, updated_at = ${now},
  -- A new key takes the size of the new upload; the same key keeps its size;
  -- no image has no size.
  avatar_file_size = CASE
    WHEN ${avatarObjectKey} IS NULL THEN NULL
    WHEN avatar_object_key IS ${avatarObjectKey} THEN avatar_file_size
    ELSE ${avatarFileSize} END,
  header_file_size = CASE
    WHEN ${headerObjectKey} IS NULL THEN NULL
    WHEN header_object_key IS ${headerObjectKey} THEN header_file_size
    ELSE ${headerFileSize} END`,
);
