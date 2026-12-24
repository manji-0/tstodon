import { and, desc, eq, gt, isNotNull, isNull, lte, or } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteAnnouncementById = (id: string) =>
  qb
    .delete(t.announcements)
    .where(eq(t.announcements.id, id))
    .returning({ id: t.announcements.id });

export const findAnnouncementById = (id: string) =>
  qb
    .select({
      id: t.announcements.id,
      content: t.announcements.content,
      text: t.announcements.text,
      starts_at: t.announcements.startsAt,
      ends_at: t.announcements.endsAt,
      all_day: t.announcements.allDay,
      published_at: t.announcements.publishedAt,
      created_at: t.announcements.createdAt,
      updated_at: t.announcements.updatedAt,
    })
    .from(t.announcements)
    .where(eq(t.announcements.id, id))
    .limit(1);

export const insertAnnouncement = (
  id: string,
  content: string,
  startsAt: string | null,
  endsAt: string | null,
  allDay: number,
  publishedAt: string | null,
  now: string,
  text: string | null,
) =>
  qb.insert(t.announcements).values({
    id: id,
    content: content,
    startsAt: startsAt,
    endsAt: endsAt,
    allDay: allDay,
    publishedAt: publishedAt,
    createdAt: now,
    updatedAt: now,
    text: text,
  });

export const listAdminAnnouncements = () =>
  qb
    .select({
      id: t.announcements.id,
      content: t.announcements.content,
      text: t.announcements.text,
      starts_at: t.announcements.startsAt,
      ends_at: t.announcements.endsAt,
      all_day: t.announcements.allDay,
      published_at: t.announcements.publishedAt,
      created_at: t.announcements.createdAt,
      updated_at: t.announcements.updatedAt,
    })
    .from(t.announcements)
    .orderBy(desc(t.announcements.createdAt), desc(t.announcements.id));

export const listPublishedAnnouncements = (now: string) =>
  qb
    .select({
      id: t.announcements.id,
      content: t.announcements.content,
      text: t.announcements.text,
      starts_at: t.announcements.startsAt,
      ends_at: t.announcements.endsAt,
      all_day: t.announcements.allDay,
      published_at: t.announcements.publishedAt,
      created_at: t.announcements.createdAt,
      updated_at: t.announcements.updatedAt,
    })
    .from(t.announcements)
    .where(
      and(
        isNotNull(t.announcements.publishedAt),
        lte(t.announcements.publishedAt, now),
        or(isNull(t.announcements.startsAt), lte(t.announcements.startsAt, now)),
        or(isNull(t.announcements.endsAt), gt(t.announcements.endsAt, now)),
      ),
    )
    .orderBy(desc(t.announcements.publishedAt), desc(t.announcements.id));

export const setAnnouncementPublished = (id: string, publishedAt: string | null, now: string) =>
  qb
    .update(t.announcements)
    .set({ publishedAt: publishedAt, updatedAt: now })
    .where(eq(t.announcements.id, id))
    .returning({ id: t.announcements.id });

export const updateAnnouncement = (
  id: string,
  content: string,
  startsAt: string | null,
  endsAt: string | null,
  allDay: number,
  publishedAt: string | null,
  now: string,
  text: string | null,
) =>
  qb
    .update(t.announcements)
    .set({
      content: content,
      startsAt: startsAt,
      endsAt: endsAt,
      allDay: allDay,
      publishedAt: publishedAt,
      updatedAt: now,
      text: text,
    })
    .where(eq(t.announcements.id, id))
    .returning({ id: t.announcements.id });
