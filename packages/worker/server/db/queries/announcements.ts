import { and, desc, eq, gt, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteAnnouncementById = statement<[id: string]>((id) =>
  qb
    .delete(t.announcements)
    .where(eq(t.announcements.id, id))
    .returning({ id: t.announcements.id }),
);

export const findAnnouncementById = statement<[id: string]>((id) =>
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
    .limit(1),
);

export const insertAnnouncement = statement<
  [
    id: string,
    content: string,
    startsAt: string | null,
    endsAt: string | null,
    allDay: number,
    publishedAt: string | null,
    now: string,
    text: string | null,
  ]
>((id, content, startsAt, endsAt, allDay, publishedAt, now, text) =>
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
  }),
);

export const listAdminAnnouncements = statement<[]>(() =>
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
    .orderBy(desc(t.announcements.createdAt), desc(t.announcements.id)),
);

export const listPublishedAnnouncements = statement<[now: string]>((now) =>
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
    .orderBy(desc(t.announcements.publishedAt), desc(t.announcements.id)),
);

export const setAnnouncementPublished = statement<
  [id: string, publishedAt: string | null, now: string]
>((id, publishedAt, now) =>
  qb
    .update(t.announcements)
    .set({ publishedAt: sql`${publishedAt}`, updatedAt: sql`${now}` })
    .where(eq(t.announcements.id, id))
    .returning({ id: t.announcements.id }),
);

export const updateAnnouncement = statement<
  [
    id: string,
    content: string,
    startsAt: string | null,
    endsAt: string | null,
    allDay: number,
    publishedAt: string | null,
    now: string,
    text: string | null,
  ]
>((id, content, startsAt, endsAt, allDay, publishedAt, now, text) =>
  qb
    .update(t.announcements)
    .set({
      content: sql`${content}`,
      startsAt: sql`${startsAt}`,
      endsAt: sql`${endsAt}`,
      allDay: sql`${allDay}`,
      publishedAt: sql`${publishedAt}`,
      updatedAt: sql`${now}`,
      text: sql`${text}`,
    })
    .where(eq(t.announcements.id, id))
    .returning({ id: t.announcements.id }),
);
