import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { ApiAccount, ApiStatus } from "@tstodon/api";
import { expectContract } from "../test/api-contract";
import { authHeaders, signedInAccount } from "../test/auth-fixture";

/**
 * Mastodon v4.7.6 pages these account lists with `paginate_by_max_id`: newest
 * first by `max_id` and `since_id`, with no `min_id`, and `rel="prev"` names
 * `since_id`.
 */

const request = async (email: string, path: string, method = "GET", body?: unknown) => {
  const response = await SELF.fetch(`https://example.com${path}`, {
    method,
    headers: { "content-type": "application/json", ...(await authHeaders(email)) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(response.status, path).toBe(200);
  return response;
};

/** A page's account ids and the cursors its `Link` header names. */
const page = async (email: string, path: string) => {
  const response = await request(email, path);
  const link = response.headers.get("Link") ?? "";
  const rel = (name: string) => {
    const url = new RegExp(`<([^>]+)>; rel="${name}"`).exec(link)?.[1];
    return url === undefined ? {} : Object.fromEntries(new URL(url).searchParams);
  };
  return {
    ids: expectContract(z.array(ApiAccount), await response.json()).map((account) => account.id),
    next: rel("next"),
    prev: rel("prev"),
  };
};

/** Three accounts, oldest first. */
const three = async (prefix: string) => {
  const accounts: { id: string; email: string }[] = [];
  for (const n of [1, 2, 3]) {
    const email = `${prefix}-${n}@example.com`;
    accounts.push({ id: (await signedInAccount(email)).id, email });
  }
  return accounts;
};

const expectMaxIdPages = async (email: string, path: string, newestFirst: string[]) => {
  const first = await page(email, `${path}?limit=2`);
  expect(first.ids, path).toEqual(newestFirst.slice(0, 2));
  expect(first.prev, path).toEqual({ limit: "2", since_id: expect.any(String) });

  const last = await page(email, `${path}?limit=2&max_id=${first.next.max_id ?? ""}`);
  expect(last.ids, path).toEqual(newestFirst.slice(2));
  const oldest = last.prev.since_id ?? "";
  expect((await page(email, `${path}?limit=1&since_id=${oldest}`)).ids, path).toEqual(
    newestFirst.slice(0, 1),
  );
  // `min_id` is not read: the page is the newest one, not the one above it.
  expect((await page(email, `${path}?limit=1&min_id=${oldest}`)).ids, path).toEqual(
    newestFirst.slice(0, 1),
  );
};

describe("account lists paged by max_id and since_id only", () => {
  it.each(["block", "mute"])("pages the viewer's %ss", async (action) => {
    const viewer = `max-id-${action}@example.com`;
    const targets = await three(`max-id-${action}-target`);
    for (const target of targets) {
      await request(viewer, `/api/v1/accounts/${target.id}/${action}`, "POST");
    }
    await expectMaxIdPages(
      viewer,
      `/api/v1/${action}s`,
      targets.map((target) => target.id).toReversed(),
    );
  });

  it("pages followers", async () => {
    const viewer = "max-id-followed@example.com";
    const { id } = await signedInAccount(viewer);
    const followers = await three("max-id-follower");
    for (const follower of followers) {
      await request(follower.email, `/api/v1/accounts/${id}/follow`, "POST");
    }
    await expectMaxIdPages(
      viewer,
      `/api/v1/accounts/${id}/followers`,
      followers.map((follower) => follower.id).toReversed(),
    );
  });

  it("pages follows and endorsements", async () => {
    const viewer = "max-id-following@example.com";
    const { id } = await signedInAccount(viewer);
    const targets = await three("max-id-following-target");
    for (const target of targets) {
      await request(viewer, `/api/v1/accounts/${target.id}/follow`, "POST");
      await request(viewer, `/api/v1/accounts/${target.id}/endorse`, "POST");
    }
    const newestFirst = targets.map((target) => target.id).toReversed();
    await expectMaxIdPages(viewer, `/api/v1/accounts/${id}/following`, newestFirst);
    await expectMaxIdPages(viewer, "/api/v1/endorsements", newestFirst);
    await expectMaxIdPages(viewer, `/api/v1/accounts/${id}/endorsements`, newestFirst);
  });

  it("pages who favourited and boosted a status, and a notification group's accounts", async () => {
    const author = "max-id-engaged@example.com";
    const status = expectContract(
      ApiStatus,
      await (
        await request(author, "/api/v1/statuses", "POST", { status: "who likes this?" })
      ).json(),
    );
    const fans = await three("max-id-fan");
    for (const fan of fans) {
      await request(fan.email, `/api/v1/statuses/${status.id}/favourite`, "POST");
      await request(fan.email, `/api/v1/statuses/${status.id}/reblog`, "POST");
    }
    const newestFirst = fans.map((fan) => fan.id).toReversed();
    await expectMaxIdPages(author, `/api/v1/statuses/${status.id}/favourited_by`, newestFirst);
    await expectMaxIdPages(author, `/api/v1/statuses/${status.id}/reblogged_by`, newestFirst);

    // Mastodon's `Link` names `min_id` here, so tstodon reads it, unlike Mastodon.
    const groups = z
      .object({ notification_groups: z.array(z.object({ group_key: z.string() })) })
      .parse(await (await request(author, "/api/v2/notifications?types[]=favourite")).json());
    const path = `/api/v2/notifications/${groups.notification_groups[0]?.group_key ?? ""}/accounts`;
    const first = await page(author, `${path}?limit=2`);
    expect(first.ids).toEqual(newestFirst.slice(0, 2));
    const last = await page(author, `${path}?limit=2&max_id=${first.next.max_id ?? ""}`);
    const newer = await page(author, `${path}?limit=2&min_id=${last.prev.min_id ?? ""}`);
    expect(newer.ids).toEqual(newestFirst.slice(0, 2));
    expect(newer.prev).toEqual(first.prev);
  });
});
