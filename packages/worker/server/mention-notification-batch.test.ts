import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { ApiStatus } from "@tstodon/api";
import { expectContract } from "../test/api-contract";
import { authHeaders, signedInAccount } from "../test/auth-fixture";
import { failingStatements } from "../test/d1-fault";
import { listOutboundActivities } from "./outbox-store";

/**
 * A post stores its mentions' notifications in one batch with its `Create`.
 * A notification that cannot be stored must not cost the `Create`, nor fail a
 * post that is already stored: the client would send it again.
 */

const mentionPost = async (email: string, username: string) => {
  const response = await SELF.fetch("https://example.com/api/v1/statuses", {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders(email)) },
    body: JSON.stringify({ status: `hello @${username}` }),
  });
  expect(response.status).toBe(200);
  return expectContract(ApiStatus, await response.json());
};

const mentionsStored = async (accountId: string): Promise<number | undefined> =>
  (
    await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE account_id = ? AND kind = 'mention'",
    )
      .bind(accountId)
      .first<{ n: number }>()
  )?.n;

const createsQueued = async (accountId: string): Promise<number> => {
  const rows = await listOutboundActivities(env.DB, accountId, 100);
  return (rows.isOk() ? rows.value : []).filter((row) => row.kind === "Create").length;
};

const insertsNotification = (sql: string): boolean => /^\s*insert into notifications\b/i.test(sql);

describe("a post whose mention's notification is not stored", () => {
  it("answers the post and queues its Create once", async () => {
    const author = await signedInAccount("mention-batch-a@example.com");
    const mentioned = await signedInAccount("mention-batch-b@example.com");

    await failingStatements(insertsNotification, () =>
      mentionPost("mention-batch-a@example.com", mentioned.username),
    );

    expect(await createsQueued(author.id)).toBe(1);
    expect(await mentionsStored(mentioned.id)).toBe(0);
  });

  it("records the notification on its own when only the batch failed", async () => {
    const author = await signedInAccount("mention-batch-c@example.com");
    const mentioned = await signedInAccount("mention-batch-d@example.com");

    let failed = false;
    await failingStatements(
      (sql) => {
        const fails = !failed && insertsNotification(sql);
        failed ||= fails;
        return fails;
      },
      () => mentionPost("mention-batch-c@example.com", mentioned.username),
    );

    expect(await createsQueued(author.id)).toBe(1);
    expect(await mentionsStored(mentioned.id)).toBe(1);
  });
});
