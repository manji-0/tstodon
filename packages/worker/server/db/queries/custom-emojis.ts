import { asc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteCustomEmoji = statement<[id: string]>((id) =>
  qb
    .delete(t.customEmojis)
    .where(eq(t.customEmojis.id, id))
    .returning({ object_key: t.customEmojis.objectKey }),
);

export const findCustomEmojiById = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.customEmojis.id,
      shortcode: t.customEmojis.shortcode,
      object_key: t.customEmojis.objectKey,
      content_type: t.customEmojis.contentType,
      visible_in_picker: t.customEmojis.visibleInPicker,
      category: t.customEmojis.category,
      updated_at: t.customEmojis.updatedAt,
      disabled: t.customEmojis.disabled,
    })
    .from(t.customEmojis)
    .where(eq(t.customEmojis.id, id))
    .limit(1),
);

export const findCustomEmojiByShortcode = statement<[shortcode: string]>((shortcode) =>
  qb
    .select({
      id: t.customEmojis.id,
      shortcode: t.customEmojis.shortcode,
      object_key: t.customEmojis.objectKey,
      content_type: t.customEmojis.contentType,
      visible_in_picker: t.customEmojis.visibleInPicker,
      category: t.customEmojis.category,
      updated_at: t.customEmojis.updatedAt,
      disabled: t.customEmojis.disabled,
    })
    .from(t.customEmojis)
    .where(eq(t.customEmojis.shortcode, shortcode))
    .limit(1),
);

export const insertCustomEmoji = statement<
  [
    id: string,
    shortcode: string,
    objectKey: string,
    contentType: string,
    visibleInPicker: number,
    category: string | null,
    now: string,
    imageFileSize: number,
  ]
>((id, shortcode, objectKey, contentType, visibleInPicker, category, now, imageFileSize) =>
  qb.insert(t.customEmojis).values({
    id: id,
    shortcode: shortcode,
    objectKey: objectKey,
    contentType: contentType,
    visibleInPicker: visibleInPicker,
    category: category,
    createdAt: now,
    updatedAt: now,
    imageFileSize: imageFileSize,
  }),
);

export const listCustomEmojiRows = statement<[]>(() =>
  qb
    .select({
      id: t.customEmojis.id,
      shortcode: t.customEmojis.shortcode,
      object_key: t.customEmojis.objectKey,
      content_type: t.customEmojis.contentType,
      visible_in_picker: t.customEmojis.visibleInPicker,
      category: t.customEmojis.category,
      updated_at: t.customEmojis.updatedAt,
      disabled: t.customEmojis.disabled,
    })
    .from(t.customEmojis)
    .orderBy(asc(t.customEmojis.shortcode)),
);

export const replaceCustomEmojiImage = statement<
  [id: string, objectKey: string, contentType: string, now: string, imageFileSize: number]
>((id, objectKey, contentType, now, imageFileSize) =>
  qb
    .update(t.customEmojis)
    .set({
      objectKey: sql`${objectKey}`,
      contentType: sql`${contentType}`,
      updatedAt: sql`${now}`,
      imageFileSize: sql`${imageFileSize}`,
    })
    .where(eq(t.customEmojis.id, id))
    .returning({ id: t.customEmojis.id }),
);

export const setCustomEmojiDisabled = statement<[id: string, disabled: number, now: string]>(
  (id, disabled, now) =>
    qb
      .update(t.customEmojis)
      .set({ disabled: sql`${disabled}`, updatedAt: sql`${now}` })
      .where(eq(t.customEmojis.id, id))
      .returning({ id: t.customEmojis.id }),
);

export const updateCustomEmojiAttributes = statement<
  [id: string, visibleInPicker: number, category: string | null, now: string]
>((id, visibleInPicker, category, now) =>
  qb
    .update(t.customEmojis)
    .set({
      visibleInPicker: sql`${visibleInPicker}`,
      category: sql`${category}`,
      updatedAt: sql`${now}`,
    })
    .where(eq(t.customEmojis.id, id))
    .returning({ id: t.customEmojis.id }),
);
