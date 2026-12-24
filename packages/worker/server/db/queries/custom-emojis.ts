import { asc, eq } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteCustomEmoji = (id: string) =>
  qb
    .delete(t.customEmojis)
    .where(eq(t.customEmojis.id, id))
    .returning({ object_key: t.customEmojis.objectKey });

export const findCustomEmojiById = (id: string) =>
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
    .limit(1);

export const findCustomEmojiByShortcode = (shortcode: string) =>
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
    .limit(1);

export const insertCustomEmoji = (
  id: string,
  shortcode: string,
  objectKey: string,
  contentType: string,
  visibleInPicker: number,
  category: string | null,
  now: string,
  imageFileSize: number,
) =>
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
  });

export const listCustomEmojiRows = () =>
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
    .orderBy(asc(t.customEmojis.shortcode));

export const replaceCustomEmojiImage = (
  id: string,
  objectKey: string,
  contentType: string,
  now: string,
  imageFileSize: number,
) =>
  qb
    .update(t.customEmojis)
    .set({
      objectKey: objectKey,
      contentType: contentType,
      updatedAt: now,
      imageFileSize: imageFileSize,
    })
    .where(eq(t.customEmojis.id, id))
    .returning({ id: t.customEmojis.id });

export const setCustomEmojiDisabled = (id: string, disabled: number, now: string) =>
  qb
    .update(t.customEmojis)
    .set({ disabled: disabled, updatedAt: now })
    .where(eq(t.customEmojis.id, id))
    .returning({ id: t.customEmojis.id });

export const updateCustomEmojiAttributes = (
  id: string,
  visibleInPicker: number,
  category: string | null,
  now: string,
) =>
  qb
    .update(t.customEmojis)
    .set({ visibleInPicker: visibleInPicker, category: category, updatedAt: now })
    .where(eq(t.customEmojis.id, id))
    .returning({ id: t.customEmojis.id });
