import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { signedInAccount } from "../test/auth-fixture";
import { findShownStatusAnywhere, findStatusAnywhere, showsFoundStatus } from "./found-status";

const AT = "2026-01-01T00:00:00.000Z";
const VISIBILITIES = ["public", "unlisted", "private", "direct"] as const;

const accounts = async () => ({
  author: await signedInAccount("shown-author@example.com"),
  suspended: await signedInAccount("shown-suspended@example.com"),
  blocked: await signedInAccount("shown-blocked@example.com"),
  follower: await signedInAccount("shown-follower@example.com"),
  stranger: await signedInAccount("shown-stranger@example.com"),
});

const shownId = async (id: string, viewerId: string | undefined): Promise<string | undefined> =>
  (await findShownStatusAnywhere(env, id, viewerId))._unsafeUnwrap()?.status.id;

describe("findShownStatusAnywhere", () => {
  let people: Awaited<ReturnType<typeof accounts>>;
  beforeAll(async () => {
    people = await accounts();
    const { author, suspended, blocked, follower } = people;
    await env.DB.batch([
      ...[author, suspended].flatMap((account) =>
        VISIBILITIES.map((visibility) =>
          env.DB.prepare(
            `INSERT INTO statuses (id, account_id, kind, content_text, visibility, sensitive, created_at)
             VALUES (?, ?, 'LocalNote', 'x', ?, 0, ?)`,
          ).bind(`shown-${account.id}-${visibility}`, account.id, visibility, AT),
        ),
      ),
      env.DB.prepare(
        "INSERT INTO blocks (id, blocker_account_id, target_account_id, target_actor_uri, created_at) VALUES ('shown-b', ?, ?, ?, ?)",
      ).bind(author.id, blocked.id, `https://example.com/users/${blocked.username}`, AT),
      env.DB.prepare(
        "INSERT INTO follows (id, follower_account_id, target_account_id, kind, created_at) VALUES ('shown-f', ?, ?, 'Accepted', ?)",
      ).bind(follower.id, author.id, AT),
      env.DB.prepare(
        "INSERT INTO account_moderation (account_id, moderation) VALUES (?, 'Suspended')",
      ).bind(suspended.id),
    ]);
  });

  it("shows each viewer what the status policy shows it", async () => {
    const { author, blocked, follower, stranger } = people;
    const seenBy = async (viewerId: string | undefined) => {
      const seen = await Promise.all(
        VISIBILITIES.map(async (visibility) =>
          (await shownId(`shown-${author.id}-${visibility}`, viewerId)) ? [visibility] : [],
        ),
      );
      return seen.flat();
    };
    expect(await seenBy(author.id)).toEqual(["public", "unlisted", "private", "direct"]);
    expect(await seenBy(follower.id)).toEqual(["public", "unlisted", "private"]);
    expect(await seenBy(stranger.id)).toEqual(["public", "unlisted"]);
    expect(await seenBy(undefined)).toEqual(["public", "unlisted"]);
    expect(await seenBy(blocked.id)).toEqual([]);
  });

  it("shows no status of a suspended author, and agrees with showsFoundStatus throughout", async () => {
    for (const viewer of [undefined, ...Object.values(people)]) {
      for (const account of [people.author, people.suspended]) {
        for (const visibility of VISIBILITIES) {
          const id = `shown-${account.id}-${visibility}`;
          const found = (await findStatusAnywhere(env.DB, id))._unsafeUnwrap();
          if (found === undefined) {
            throw new Error(`no status ${id}`);
          }
          const shown = (await showsFoundStatus(env, found, viewer?.id))._unsafeUnwrap();
          expect(await shownId(id, viewer?.id), `${visibility} to ${viewer?.username}`).toBe(
            shown ? id : undefined,
          );
          expect(account === people.suspended && shown).toBe(false);
        }
      }
    }
  });

  it("finds nothing under an unknown id", async () => {
    expect(await shownId("shown-none", people.author.id)).toBeUndefined();
  });
});
