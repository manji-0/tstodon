import { SELF, env } from "cloudflare:test";
import { IsoInstant, RemoteActor } from "@tstodon/domain";
import { nowIso } from "./clock";
import { parseInstanceIdentity } from "./runtime-config";
import { upsertRemoteActor } from "./remote-actor-store";
import { persistRemoteObject } from "./remote-status-persist";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { schemaResult } from "@tstodon/core";
import { authHeaders } from "../test/auth-fixture";
import { cacheLinkCard, processLinkCardJob, remoteCardUrl } from "./link-card";
import { processOutboxJob } from "./outbox-job";
import { runOrQueue } from "./inline-job";
import { unsignedFetch } from "./federated-fetch";
import { withHostAddresses } from "../test/host-resolver-fixture";

const auth = (email: string): Promise<Record<string, string>> => authHeaders(email);

const json = async (
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> => {
  const response = await SELF.fetch(`https://example.com${path}`, init);
  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("json") ? await response.json() : await response.text();
  return { status: response.status, body };
};

const read = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const parsed = schemaResult(schema)(body);
  expect(parsed.isOk()).toBe(true);
  if (parsed.isErr()) {
    throw new Error("response schema rejected");
  }
  return parsed.value;
};

const CardSchema = z.object({
  url: z.string().min(1),
  title: z.string(),
  description: z.string(),
  type: z.string().min(1),
  provider_name: z.string(),
  provider_url: z.string(),
  image: z.string().nullable(),
});

const StatusSchema = z.object({ id: z.string().min(1), card: CardSchema.nullable() });

const OG_HTML = `<!doctype html><html><head>
<meta property="og:title" content="A Fine Article" />
<meta property="og:description" content="Plenty to say &amp; more" />
<meta property="og:site_name" content="Example News" />
<meta property="og:image" content="/cover.jpg" />
<title>ignored</title></head><body>hi</body></html>`;

/**
 * Install a fetch stub for one test. Only the calls the handler answers are
 * counted, and anything else falls through to the real fetch, so another test
 * file running in this isolate cannot skew the count.
 */
const withFetchStub = async (
  handler: (url: URL) => Response | undefined,
  run: () => Promise<unknown>,
): Promise<number> => {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const stubbed = handler(new URL(href));
    if (stubbed) {
      calls += 1;
      return stubbed;
    }
    return original(input, init);
  };
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
  return calls;
};

const postStatus = async (email: string, status: string): Promise<z.infer<typeof StatusSchema>> => {
  const response = await json("/api/v1/statuses", {
    method: "POST",
    headers: { "content-type": "application/json", ...(await auth(email)) },
    body: JSON.stringify({ status }),
  });
  expect(response.status).toBe(200);
  return read(StatusSchema, response.body);
};

const statusCard = async (statusId: string): Promise<z.infer<typeof CardSchema> | null> => {
  const response = await json(`/api/v1/statuses/${statusId}`);
  expect(response.status).toBe(200);
  return read(StatusSchema, response.body).card;
};

/** The status's card, once the unfurl its post started has stored it. */
const cardOnceUnfurled = (statusId: string) =>
  vi.waitFor(
    async () => {
      const card = await statusCard(statusId);
      if (!card) {
        throw new Error("no card yet");
      }
      return card;
    },
    { timeout: 10_000, interval: 50 },
  );

const unfurl = (statusId: string, url: string) =>
  processLinkCardJob(env, { kind: "ProcessLinkCard", target: "Status", id: statusId, url });

describe("link cards", () => {
  it("unfurls after the response, caches it, and renders the card", async () => {
    const email = "card-author@example.com";
    const calls = await withFetchStub(
      (url) =>
        url.hostname === "news.example"
          ? new Response(OG_HTML, { headers: { "content-type": "text/html; charset=utf-8" } })
          : undefined,
      async () => {
        const created = await postStatus(
          email,
          "please read https://news.example/story-one it is good",
        );
        const card = await cardOnceUnfurled(created.id);
        expect(card.title).toBe("A Fine Article");
        expect(card.description).toBe("Plenty to say & more");
        expect(card.provider_name).toBe("Example News");
        expect(card.image).toBe("https://news.example/cover.jpg");

        // The URL is cached, so another post of the same link is unfurled
        // without another fetch.
        const second = await postStatus(email, "same link again https://news.example/story-one");
        expect((await cardOnceUnfurled(second.id)).title).toBe("A Fine Article");
      },
    );
    expect(calls).toBe(1);
  });

  it("queues the unfurl only when it failed for now", async () => {
    const status = await postStatus("card-retry@example.com", "no link yet");
    const job = {
      kind: "ProcessLinkCard",
      target: "Status",
      id: status.id,
      url: "https://flaky.example/story",
    } as const;
    const queued = async (answer: Response): Promise<unknown[]> => {
      const sent: unknown[] = [];
      const recording = new Proxy(env, {
        get: (target, key) =>
          key === "OUTBOX_PROCESS_QUEUE"
            ? { send: async (message: unknown) => void sent.push(message) }
            : Reflect.get(target, key),
      });
      await withFetchStub(
        (url) => (url.hostname === "flaky.example" ? answer.clone() : undefined),
        () => runOrQueue(recording, job, processLinkCardJob),
      );
      return sent;
    };
    expect(await queued(new Response("busy", { status: 503 }))).toEqual([job]);
    expect(await statusCard(status.id)).toBeNull();
    expect(
      await queued(new Response(OG_HTML, { headers: { "content-type": "text/html" } })),
    ).toEqual([]);
    expect((await statusCard(status.id))?.title).toBe("A Fine Article");
  });

  it("does not reach into private hosts", async () => {
    const email = "card-private@example.com";
    const calls = await withFetchStub(
      (url) => (url.hostname === "127.0.0.1" ? new Response("nope", { status: 500 }) : undefined),
      async () => {
        const status = await postStatus(email, "local link http://127.0.0.1:8080/secret");
        await unfurl(status.id, "http://127.0.0.1:8080/secret");
        expect(await statusCard(status.id)).toBeNull();
      },
    );
    expect(calls).toBe(0);
  });

  it("unfurls a remote status and renders its card on the public timeline", async () => {
    const fetchedAt = IsoInstant.parse(nowIso());
    if (fetchedAt.isErr()) {
      throw new Error("clock");
    }
    const actorUri = "https://card-remote.example/users/erin";
    const actor = RemoteActor.fromFetched({
      actorUri,
      username: "erin",
      domain: "card-remote.example",
      inboxUri: `${actorUri}/inbox`,
      displayName: "erin",
      fetchedAt: fetchedAt.value,
    });
    if (actor.isErr()) {
      throw new Error("actor fixture rejected");
    }
    await upsertRemoteActor(env.DB, actor.value, []);
    const identity = parseInstanceIdentity(env);
    if (identity.isErr()) {
      throw new Error("identity");
    }
    const persisted = await persistRemoteObject(
      env,
      identity.value,
      actor.value,
      {
        id: `${actorUri}/statuses/1`,
        type: "Note",
        attributedTo: actorUri,
        content: '<p>reading <a href="https://news.example/story-remote">this</a></p>',
        published: new Date().toISOString(),
        to: ["https://www.w3.org/ns/activitystreams#Public"],
      },
      { fetchSigner: unsignedFetch },
    );
    expect(persisted.isOk()).toBe(true);
    const remoteId = persisted.isOk() && persisted.value ? persisted.value.id : "";
    expect(remoteId.length).toBeGreaterThan(0);

    await withFetchStub(
      (url) =>
        url.hostname === "news.example"
          ? new Response(OG_HTML, { headers: { "content-type": "text/html; charset=utf-8" } })
          : undefined,
      async () => {
        await processLinkCardJob(env, {
          kind: "ProcessLinkCard",
          target: "RemoteStatus",
          id: remoteId,
          url: "https://news.example/story-remote",
        });
      },
    );

    const timeline = await json("/api/v1/timelines/public");
    const status = read(
      z.array(z.object({ id: z.string(), card: CardSchema.nullable() })),
      timeline.body,
    ).find((entry) => entry.id === remoteId);
    expect(status?.card?.title).toBe("A Fine Article");
  });

  it("keeps the status when the link cannot be fetched", async () => {
    const email = "card-broken@example.com";
    await withFetchStub(
      (url) =>
        url.hostname === "missing.example"
          ? new Response("nope", { status: 404, headers: { "content-type": "text/html" } })
          : undefined,
      async () => {
        const status = await postStatus(email, "dead link https://missing.example/gone");
        await unfurl(status.id, "https://missing.example/gone");
        expect(await statusCard(status.id)).toBeNull();
      },
    );
  });

  it("refreshes a preview older than a week", async () => {
    const email = "card-ttl@example.com";
    const url = "https://news.example/story-ttl";
    let title = "First Title";
    // The title is the assertion, not the fetch count: a delayed queue
    // delivery may unfurl the same link again, which is harmless.
    const stub = (target: URL) =>
      target.hostname === "news.example"
        ? new Response(`<meta property="og:title" content="${title}" />`, {
            headers: { "content-type": "text/html" },
          })
        : undefined;

    const first = await postStatus(email, `ttl link ${url}`);
    await withFetchStub(stub, () => unfurl(first.id, url));
    expect((await statusCard(first.id))?.title).toBe("First Title");

    // Change what the origin serves, then age the cache past its TTL. The
    // post's own queued unfurl may still land after the aging and refresh
    // the row, so age it again until it stays aged.
    title = "Second Title";
    const aged = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    for (let stable = 0; stable < 3;) {
      const row = await env.DB.prepare("SELECT fetched_at FROM link_cards WHERE url = ?")
        .bind(url)
        .first<{ fetched_at: string }>();
      if (row?.fetched_at === aged) {
        stable += 1;
      } else {
        stable = 0;
        await env.DB.prepare("UPDATE link_cards SET fetched_at = ? WHERE url = ?")
          .bind(aged, url)
          .run();
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const second = await postStatus(email, `ttl link again ${url}`);
    await withFetchStub(stub, () => unfurl(second.id, url));
    expect((await statusCard(second.id))?.title).toBe("Second Title");

    // Within the TTL the cache is served: the origin would say something else.
    title = "Third Title";
    const third = await postStatus(email, `ttl link third ${url}`);
    await withFetchStub(stub, () => unfurl(third.id, url));
    expect((await statusCard(third.id))?.title).toBe("Second Title");
  });

  it("does not let a failed refresh that finishes late replace a newer card", async () => {
    const email = "card-race@example.com";
    const url = "https://race.example/story";
    const status = await postStatus(email, `race link ${url}`);
    await withFetchStub(
      (target) =>
        target.hostname === "race.example"
          ? new Response(`<meta property="og:title" content="Old Title" />`, {
              headers: { "content-type": "text/html" },
            })
          : undefined,
      () => unfurl(status.id, url),
    );
    await env.DB.prepare("UPDATE link_cards SET fetched_at = ? WHERE url = ?")
      .bind(new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(), url)
      .run();

    // The first refresh hangs and then fails; a second one succeeds meanwhile.
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hung: () => void = () => {};
    const hanging = new Promise<void>((resolve) => {
      hung = resolve;
    });
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const href =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (new URL(href).hostname !== "race.example") {
        return original(input, init);
      }
      calls += 1;
      if (calls === 1) {
        hung();
        await released;
        throw new Error("network down");
      }
      return new Response(`<meta property="og:title" content="New Title" />`, {
        headers: { "content-type": "text/html" },
      });
    };
    try {
      const slow = unfurl(status.id, url);
      await hanging;
      await unfurl(status.id, url);
      expect((await statusCard(status.id))?.title).toBe("New Title");
      release();
      await slow;
    } finally {
      globalThis.fetch = original;
    }

    expect((await statusCard(status.id))?.title).toBe("New Title");
  });

  it("refreshes stale previews from cron and keeps the card when it fails", async () => {
    const url = "https://cron.example/story";
    const seeded = await cacheLinkCard(env.DB, url, {
      url,
      title: "Old Title",
      description: "",
      providerName: "cron.example",
      providerUrl: "https://cron.example",
      authorName: "",
      authorUrl: "",
      image: null,
      type: "link",
    });
    expect(seeded.isOk()).toBe(true);
    const aged = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    await env.DB.prepare("UPDATE link_cards SET fetched_at = ? WHERE url = ?")
      .bind(aged, url)
      .run();

    const calls = await withFetchStub(
      (url) =>
        url.hostname === "cron.example"
          ? new Response('<meta property="og:title" content="Fresh Title" />', {
              headers: { "content-type": "text/html" },
            })
          : undefined,
      async () => {
        expect(await processOutboxJob(env, { kind: "RefreshLinkCards" })).toBe("ok");
      },
    );
    expect(calls).toBe(1);
    const refreshed = await env.DB.prepare("SELECT card_json FROM link_cards WHERE url = ?")
      .bind(url)
      .first<{ card_json: string }>();
    expect(refreshed?.card_json).toContain("Fresh Title");

    // A failing refresh leaves the (now stale again) card in place.
    await env.DB.prepare("UPDATE link_cards SET fetched_at = ? WHERE url = ?")
      .bind(aged, url)
      .run();
    await withFetchStub(
      (url) =>
        url.hostname === "cron.example"
          ? new Response("boom", { status: 503, headers: { "content-type": "text/html" } })
          : undefined,
      async () => {
        expect(await processOutboxJob(env, { kind: "RefreshLinkCards" })).toBe("ok");
      },
    );
    const kept = await env.DB.prepare("SELECT card_json FROM link_cards WHERE url = ?")
      .bind(url)
      .first<{ card_json: string }>();
    expect(kept?.card_json).toContain("Fresh Title");
  });

  it("distinguishes transient failures from settled ones", async () => {
    const email = "card-outcomes@example.com";
    const status = await postStatus(email, "outcome link https://outcome.example/page");

    // A 404 is settled: retrying would never help.
    await withFetchStub(
      (url) =>
        url.hostname === "outcome.example"
          ? new Response("gone", { status: 404, headers: { "content-type": "text/html" } })
          : undefined,
      async () => {
        expect(
          await processLinkCardJob(env, {
            kind: "ProcessLinkCard",
            target: "Status",
            id: status.id,
            url: "https://outcome.example/page",
          }),
        ).toBe("ok");
      },
    );

    // A 500 (or a thrown fetch) asks the queue to try again.
    await withFetchStub(
      (url) =>
        url.hostname === "outcome.example"
          ? new Response("boom", { status: 500, headers: { "content-type": "text/html" } })
          : undefined,
      async () => {
        expect(
          await processLinkCardJob(env, {
            kind: "ProcessLinkCard",
            target: "Status",
            id: status.id,
            url: "https://outcome.example/retry",
          }),
        ).toBe("retry");
      },
    );
    await withFetchStub(
      () => undefined,
      async () => {
        const original = globalThis.fetch;
        globalThis.fetch = async () => {
          throw new Error("network down");
        };
        try {
          expect(
            await processLinkCardJob(env, {
              kind: "ProcessLinkCard",
              target: "Status",
              id: status.id,
              url: "https://outcome.example/down",
            }),
          ).toBe("retry");
        } finally {
          globalThis.fetch = original;
        }
      },
    );
    // A refused host is settled rather than retried.
    expect(
      await processLinkCardJob(env, {
        kind: "ProcessLinkCard",
        target: "Status",
        id: status.id,
        url: "http://127.0.0.1:9/private",
      }),
    ).toBe("ok");
  });

  it("checks every redirect hop, not only the first host", async () => {
    const status = await postStatus("card-redirect@example.com", "see https://hop.example/start");
    const redirect = (location: string) =>
      new Response(null, { status: 302, headers: { location } });
    const html = () => new Response(OG_HTML, { headers: { "content-type": "text/html" } });
    const job = (url: string) =>
      processLinkCardJob(env, { kind: "ProcessLinkCard", target: "Status", id: status.id, url });

    // A redirect to a public host is followed.
    await withFetchStub(
      (url) =>
        url.hostname === "hop.example"
          ? redirect("https://dest.example/story")
          : url.hostname === "dest.example"
            ? html()
            : undefined,
      async () => {
        expect(await job("https://hop.example/start")).toBe("ok");
        expect((await statusCard(status.id))?.title).toBe("A Fine Article");
      },
    );

    // A redirect to an IP literal in a private range is not followed.
    const privateCalls = await withFetchStub(
      (url) =>
        url.hostname === "hop2.example"
          ? redirect("http://169.254.169.254/latest/meta-data")
          : url.hostname === "169.254.169.254"
            ? html()
            : undefined,
      async () => {
        expect(await job("https://hop2.example/start")).toBe("ok");
      },
    );
    expect(privateCalls).toBe(1);

    // So is a redirect to a public name that resolves to a private address.
    await withHostAddresses({ "sneaky.example": ["10.0.0.7"] }, async () => {
      const calls = await withFetchStub(
        (url) =>
          url.hostname === "hop3.example"
            ? redirect("https://sneaky.example/internal")
            : url.hostname === "sneaky.example"
              ? html()
              : undefined,
        async () => {
          expect(await job("https://hop3.example/start")).toBe("ok");
        },
      );
      expect(calls).toBe(1);
    });
  });

  it("stops after too many redirects", async () => {
    const status = await postStatus("card-loop@example.com", "loop");
    let hops = 0;
    await withFetchStub(
      (url) => {
        if (url.hostname !== "loop.example") {
          return undefined;
        }
        hops += 1;
        return new Response(null, {
          status: 301,
          headers: { location: `https://loop.example/${hops}` },
        });
      },
      async () => {
        expect(
          await processLinkCardJob(env, {
            kind: "ProcessLinkCard",
            target: "Status",
            id: status.id,
            url: "https://loop.example/0",
          }),
        ).toBe("ok");
      },
    );
    expect(hops).toBe(6);
    expect(await statusCard(status.id)).toBeNull();
  });
});

describe("the link a remote status's card is for", () => {
  it.each([
    [
      "skips a mention and a hashtag, and reads the href's entities",
      '<p><span class="h-card"><a href="https://r.example/@bob" class="u-url mention">@<span>bob</span></a></span> ' +
        '<a href="https://r.example/tags/x" class="mention hashtag">#<span>x</span></a> ' +
        '<a href="https://news.example/a?b=1&amp;c=2" rel="nofollow noopener" target="_blank">news</a></p>',
      "https://news.example/a?b=1&c=2",
    ],
    [
      "skips a quote post's quote-inline link",
      '<p class="quote-inline">RE: <a href="https://r.example/@x/1">https://r.example/@x/1</a></p><p>see <a href="https://news.example/b">b</a></p>',
      "https://news.example/b",
    ],
    [
      "finds none in links it skips",
      '<p><a href="https://r.example/tags/y" class="hashtag" rel="tag">#y</a></p>',
      undefined,
    ],
    [
      "falls back on a URL that is not a link, outside the links it skips",
      '<p><a href="https://r.example/@bob" class="u-url mention">@bob https://r.example/@bob</a> https://news.example/plain</p>',
      "https://news.example/plain",
    ],
    [
      "reads attributes however the remote server quotes them, and no link in a comment",
      '<p><!-- <a href="https://hidden.example/"> --><a href="https://pl.example/users/bob" class=\'u-url mention\'>@bob</a> ' +
        "<a href='https://news.example/c'>c</a></p>",
      "https://news.example/c",
    ],
  ])("%s", (_, html, url) => {
    expect(remoteCardUrl(html)).toBe(url);
  });
});
