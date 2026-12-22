import { createExecutionContext, SELF } from "cloudflare:test";
import { Hono } from "hono";
import { ok } from "neverthrow";
import { beforeAll, expect, it } from "vite-plus/test";
import { RateLimit } from "@tstodon/domain";
import { authHeaders } from "../test/auth-fixture";
import { envWith } from "../test/env-fixture";
import { meter, meterWork, patchD1, resetMeter } from "../test/meter";
import { bodyLimitMiddleware } from "./body-limit";
import { requireUser } from "./http";
import { createRateLimiter, rateLimitMiddleware } from "./rate-limit";

// The rate limit and the route both ask who sent a request, and the body
// limit between them replaces the request to cap its body.

beforeAll(() => {
  patchD1();
});

it("looks a request's token up once, also when its body is capped", async () => {
  const headers = await authHeaders("authenticate-once@example.com");
  // The account's first request records its sign-in time; let that happen here.
  await SELF.fetch("https://example.com/api/v1/accounts/verify_credentials", { headers });
  const app = new Hono<{ Bindings: Env }>();
  app.use(
    rateLimitMiddleware(
      createRateLimiter({
        counters: () => async (_subject, hits, nowMs) =>
          ok(RateLimit.count({}, hits, nowMs).states),
        now: () => Date.now(),
      }),
    ),
  );
  app.use(bodyLimitMiddleware);
  app.post("*", async (c) => {
    const user = await requireUser(c);
    return c.json({ status: await c.req.json(), known: user.isOk() });
  });

  resetMeter();
  const response = await meterWork(async () =>
    app.request(
      "https://example.com/api/v1/statuses",
      {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify("hello"),
      },
      envWith({ RATE_LIMITS_ENABLED: "true" }),
      createExecutionContext(),
    ),
  );

  expect(await response.json()).toEqual({ status: "hello", known: true });
  expect(meter.tally.sql.filter((sql) => sql.includes(" AS token_id,"))).toHaveLength(1);
});
