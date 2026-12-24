import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { runD1, type RepositoryError } from "./d1";
import {
  deleteAnnouncementById as deleteAnnouncementByIdSql,
  findAnnouncementById as findAnnouncementByIdSql,
  insertAnnouncement as insertAnnouncementSql,
  listAdminAnnouncements as listAdminAnnouncementsSql,
  listPublishedAnnouncements as listPublishedAnnouncementsSql,
  setAnnouncementPublished as setAnnouncementPublishedSql,
  updateAnnouncement as updateAnnouncementSql,
} from "./db/queries/announcements";
import { newEntityId } from "./ids";
import type { Announcement } from "./runtime-config";
import { queryTyped, runTyped } from "./typed-sql";

const IdRow = z.object({ id: z.string() });

export const AnnouncementRowSchema = z.object({
  id: z.string().min(1),
  content: z.string(),
  text: z.string().nullable(),
  starts_at: z.string().nullable(),
  ends_at: z.string().nullable(),
  all_day: z.number(),
  published_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type AnnouncementRow = z.infer<typeof AnnouncementRowSchema>;

export type AnnouncementInput = Readonly<{
  /** HTML: the text as one escaped paragraph when `text` is set. */
  content: string;
  /** The text an admin wrote, which the public document renders; `null` serves `content`. */
  text: string | null;
  startsAt: string | null;
  endsAt: string | null;
  allDay: boolean;
  publishedAt: string | null;
}>;

/** Adapt a stored row to the shape the public announcement document builder uses. */
export const announcementFromRow = (row: AnnouncementRow): Announcement => ({
  id: row.id,
  body: row.text === null ? { kind: "Html", html: row.content } : { kind: "Text", text: row.text },
  startsAt: row.starts_at,
  endsAt: row.ends_at,
  allDay: row.all_day !== 0,
  publishedAt: row.published_at,
  updatedAt: row.updated_at,
  reactions: [],
});

export const listAdminAnnouncements = async (
  db: D1Database,
): Promise<Result<AnnouncementRow[], RepositoryError>> =>
  runD1(async () => queryTyped(db, listAdminAnnouncementsSql(), AnnouncementRowSchema));

/** Announcements authored at runtime that are live at `now`. */
export const listPublishedAnnouncements = async (
  db: D1Database,
  now: string,
): Promise<Result<AnnouncementRow[], RepositoryError>> =>
  runD1(async () => queryTyped(db, listPublishedAnnouncementsSql(now), AnnouncementRowSchema));

export const findAnnouncementRowById = async (
  db: D1Database,
  id: string,
): Promise<Result<AnnouncementRow | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, findAnnouncementByIdSql(id), AnnouncementRowSchema);
    return rows[0];
  });

export const insertAnnouncement = async (
  db: D1Database,
  input: AnnouncementInput,
): Promise<Result<string, RepositoryError>> => {
  const id = newEntityId();
  const written = await runD1(async () => {
    await runTyped(
      db,
      insertAnnouncementSql(
        id,
        input.content,
        input.startsAt,
        input.endsAt,
        input.allDay ? 1 : 0,
        input.publishedAt,
        nowIso(),
        input.text,
      ),
    );
  });
  if (written.isErr()) {
    return err(written.error);
  }
  return ok(id);
};

export const updateAnnouncement = async (
  db: D1Database,
  id: string,
  input: AnnouncementInput,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      updateAnnouncementSql(
        id,
        input.content,
        input.startsAt,
        input.endsAt,
        input.allDay ? 1 : 0,
        input.publishedAt,
        nowIso(),
        input.text,
      ),
      IdRow,
    );
    return rows.length > 0;
  });

export const setAnnouncementPublished = async (
  db: D1Database,
  id: string,
  publishedAt: string | null,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      setAnnouncementPublishedSql(id, publishedAt, nowIso()),
      IdRow,
    );
    return rows.length > 0;
  });

export const deleteAnnouncementById = async (
  db: D1Database,
  id: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, deleteAnnouncementByIdSql(id), IdRow);
    return rows.length > 0;
  });
