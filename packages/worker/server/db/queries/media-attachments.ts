import { and, asc, eq, gte, isNull, lt, or, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const attachMediaToStatus = statement<
  [statusId: string, mediaId: string, accountId: string, position: number]
>((statusId, mediaId, accountId, position) =>
  qb
    .update(t.mediaAttachments)
    .set({ statusId: sql`${statusId}`, position: sql`${position}` })
    .where(
      and(
        eq(t.mediaAttachments.id, mediaId),
        eq(t.mediaAttachments.accountId, accountId),
        or(isNull(t.mediaAttachments.statusId), eq(t.mediaAttachments.statusId, statusId)),
      ),
    ),
);

/**
 * The bytes of the attachments uploaded each day from `from` up to `to`,
 * counted as `sumStoredMediaBytes` counts them, for the
 * `instance_media_attachments` measure.
 */
export const dailyMediaAttachmentBytes = statement<[from: string, to: string]>((from, to) =>
  qb
    .select({
      day: sql`substr(${t.mediaAttachments.createdAt}, 1, 10)`.as("day"),
      n: sql`SUM(${t.mediaAttachments.fileSize} + COALESCE(${t.mediaAttachments.previewFileSize}, 0))`.as(
        "n",
      ),
    })
    .from(t.mediaAttachments)
    .where(and(gte(t.mediaAttachments.createdAt, from), lt(t.mediaAttachments.createdAt, to)))
    .groupBy(sql`day`),
);

export const deleteMedia = statement<[id: string, accountId: string]>((id, accountId) =>
  qb
    .delete(t.mediaAttachments)
    .where(and(eq(t.mediaAttachments.id, id), eq(t.mediaAttachments.accountId, accountId)))
    .returning({
      object_key: t.mediaAttachments.objectKey,
      preview_object_key: t.mediaAttachments.previewObjectKey,
    }),
);

/**
 * The owner's media a status deletion removes, as Mastodon's
 * `RemoveStatusService#remove_media`: what the status holds, and what an edit
 * took off it that its edit history still shows (Mastodon keeps that attached).
 * Media an edit took off and another status now holds stays with that status.
 */
export const deleteStatusMedia = statement<[statusId: string, accountId: string]>(
  (statusId, accountId) => sql`DELETE FROM ${t.mediaAttachments}
WHERE account_id = ${accountId}
  AND (
    status_id = ${statusId}
    OR (
      status_id IS NULL
      AND id IN (
        SELECT json_extract(j.value, '$.id')
        FROM ${t.statusEdits} e, json_each(e.snapshot_json, '$.media_attachments') j
        WHERE e.status_id = ${statusId}
      )
    )
  )
RETURNING object_key, preview_object_key`,
);

/**
 * Up to `limit` of the oldest media no status holds, uploaded before
 * `createdBefore`, as Mastodon's `Vacuum::MediaAttachmentsVacuum` removes
 * them. Media a scheduled post names is kept (Mastodon's `unattached` scope
 * also requires no `scheduled_status_id`), and so is media an edit took off a
 * status whose edit history still shows it (Mastodon keeps that attached).
 */
export const deleteUnattachedMedia = statement<[createdBefore: string, limit: number]>(
  (createdBefore, limit) => sql`DELETE FROM ${t.mediaAttachments}
WHERE id IN (
    SELECT m.id FROM ${t.mediaAttachments} m
    WHERE m.status_id IS NULL
      AND m.created_at < ${createdBefore}
      AND NOT EXISTS (
        SELECT 1 FROM ${t.scheduledStatuses} s, json_each(s.params_json, '$.media_ids') j
        WHERE s.account_id = m.account_id AND j.value = m.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM ${t.statuses} st
        JOIN ${t.statusEdits} e ON e.status_id = st.id,
        json_each(e.snapshot_json, '$.media_attachments') j
        WHERE st.account_id = m.account_id AND json_extract(j.value, '$.id') = m.id
      )
    ORDER BY m.created_at
    LIMIT ${limit}
  )
RETURNING object_key, preview_object_key`,
);

export const detachStatusMedia = statement<[statusId: string, accountId: string]>(
  (statusId, accountId) =>
    qb
      .update(t.mediaAttachments)
      .set({ statusId: null, position: null })
      .where(
        and(eq(t.mediaAttachments.statusId, statusId), eq(t.mediaAttachments.accountId, accountId)),
      ),
);

export const findMediaById = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.mediaAttachments.id,
      account_id: t.mediaAttachments.accountId,
      status_id: t.mediaAttachments.statusId,
      object_key: t.mediaAttachments.objectKey,
      content_type: t.mediaAttachments.contentType,
      created_at: t.mediaAttachments.createdAt,
      description: t.mediaAttachments.description,
      focus_x: t.mediaAttachments.focusX,
      focus_y: t.mediaAttachments.focusY,
      width: t.mediaAttachments.width,
      height: t.mediaAttachments.height,
      preview_object_key: t.mediaAttachments.previewObjectKey,
      preview_width: t.mediaAttachments.previewWidth,
      preview_height: t.mediaAttachments.previewHeight,
      blurhash: t.mediaAttachments.blurhash,
      thumbnail_content_type: t.mediaAttachments.thumbnailContentType,
    })
    .from(t.mediaAttachments)
    .where(eq(t.mediaAttachments.id, id)),
);

/**
 * The sizes are those of the stored original and preview.
 */
export const insertMedia = statement<
  [
    id: string,
    accountId: string,
    objectKey: string,
    contentType: string,
    createdAt: string,
    description: string | null,
    focusX: number | null,
    focusY: number | null,
    width: number | null,
    height: number | null,
    previewObjectKey: string | null,
    previewWidth: number | null,
    previewHeight: number | null,
    blurhash: string | null,
    fileSize: number,
    previewFileSize: number | null,
    thumbnailContentType: string | null,
  ]
>(
  (
    id,
    accountId,
    objectKey,
    contentType,
    createdAt,
    description,
    focusX,
    focusY,
    width,
    height,
    previewObjectKey,
    previewWidth,
    previewHeight,
    blurhash,
    fileSize,
    previewFileSize,
    thumbnailContentType,
  ) =>
    qb.insert(t.mediaAttachments).values({
      id: id,
      accountId: accountId,
      objectKey: objectKey,
      contentType: contentType,
      createdAt: createdAt,
      description: description,
      focusX: focusX,
      focusY: focusY,
      width: width,
      height: height,
      previewObjectKey: previewObjectKey,
      previewWidth: previewWidth,
      previewHeight: previewHeight,
      blurhash: blurhash,
      fileSize: fileSize,
      previewFileSize: previewFileSize,
      thumbnailContentType: thumbnailContentType,
    }),
);

export const listMediaIdsForStatus = statement<[statusId: string]>((statusId) =>
  qb
    .select({ id: t.mediaAttachments.id })
    .from(t.mediaAttachments)
    .where(eq(t.mediaAttachments.statusId, statusId))
    .orderBy(asc(t.mediaAttachments.position)),
);

export const listMediaObjectKeysForAccount = statement<[accountId: string]>(
  (accountId) => sql`SELECT object_key FROM ${t.mediaAttachments} WHERE account_id = ${accountId}
UNION
SELECT preview_object_key AS object_key FROM ${t.mediaAttachments}
WHERE account_id = ${accountId} AND preview_object_key IS NOT NULL`,
);

/**
 * What one account's media take in the `MEDIA` bucket, counted as
 * `sumStoredMediaBytes` counts them: its attachments, avatar and header.
 */
export const sumAccountMediaBytes = statement<[accountId: string]>(
  (accountId) => sql`SELECT
  (SELECT COALESCE(SUM(file_size + COALESCE(preview_file_size, 0)), 0)
   FROM ${t.mediaAttachments} WHERE account_id = ${accountId}) AS attachments,
  (SELECT COALESCE(SUM(COALESCE(avatar_file_size, 0) + COALESCE(header_file_size, 0)), 0)
   FROM ${t.accountProfiles} WHERE account_id = ${accountId}) AS profiles`,
);

/**
 * What the `MEDIA` bucket holds, by what holds it, from the recorded sizes:
 * attachment originals and previews; avatars and headers; custom emoji images.
 */
export const sumStoredMediaBytes = statement<[]>(
  () => sql`SELECT
  (SELECT COALESCE(SUM(file_size + COALESCE(preview_file_size, 0)), 0)
   FROM ${t.mediaAttachments}) AS attachments,
  (SELECT COALESCE(SUM(COALESCE(avatar_file_size, 0) + COALESCE(header_file_size, 0)), 0)
   FROM ${t.accountProfiles}) AS profiles,
  (SELECT COALESCE(SUM(image_file_size), 0) FROM ${t.customEmojis}) AS emojis`,
);

export const updateMediaMetadata = statement<
  [
    id: string,
    accountId: string,
    description: string | null,
    focusX: number | null,
    focusY: number | null,
  ]
>((id, accountId, description, focusX, focusY) =>
  qb
    .update(t.mediaAttachments)
    .set({ description: sql`${description}`, focusX: sql`${focusX}`, focusY: sql`${focusY}` })
    .where(and(eq(t.mediaAttachments.id, id), eq(t.mediaAttachments.accountId, accountId)))
    .returning({ id: t.mediaAttachments.id }),
);

/**
 * Set or clear the custom thumbnail of an attachment no status holds.
 */
export const updateMediaThumbnail = statement<
  [
    id: string,
    accountId: string,
    previewObjectKey: string | null,
    previewWidth: number | null,
    previewHeight: number | null,
    previewFileSize: number | null,
    blurhash: string | null,
    thumbnailContentType: string | null,
  ]
>(
  (
    id,
    accountId,
    previewObjectKey,
    previewWidth,
    previewHeight,
    previewFileSize,
    blurhash,
    thumbnailContentType,
  ) =>
    qb
      .update(t.mediaAttachments)
      .set({
        previewObjectKey: sql`${previewObjectKey}`,
        previewWidth: sql`${previewWidth}`,
        previewHeight: sql`${previewHeight}`,
        previewFileSize: sql`${previewFileSize}`,
        blurhash: sql`${blurhash}`,
        thumbnailContentType: sql`${thumbnailContentType}`,
      })
      .where(
        and(
          eq(t.mediaAttachments.id, id),
          eq(t.mediaAttachments.accountId, accountId),
          isNull(t.mediaAttachments.statusId),
        ),
      )
      .returning({ id: t.mediaAttachments.id }),
);
