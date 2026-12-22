# D1 Query Counts: tstodon and cfwdon

<!-- constrained-by ./d1-heavy-scenarios.md -->
<!-- constrained-by ./d1-write-strategy.md -->

This note compares tstodon (TypeScript) and cfwdon (Rust), two Mastodon-compatible servers on Cloudflare Workers and D1. It records how many D1 statements and serial D1 rounds each API use case costs, which ideas each server took from the other, and what is still expensive. Both repositories carry a copy of this note; [Run both servers side by side](#run-both-servers-side-by-side) is only in this one.

## How the numbers are measured

Both servers run one identical scenario and count D1 work per request:

- Nine local accounts. Alice follows Bob and Carol, and six accounts follow Alice.
- Bob writes 15 statuses. Every third one has a hashtag and mentions Alice.
- Carol boosts 3 of Bob's statuses and favourites 5. Alice favourites and bookmarks 5.
- A thread of 10 replies hangs under one of Alice's statuses.
- Bob sends Alice 3 direct messages, and Alice has a list with Bob and Carol.

Each row gives the D1 statements that ran before the response was returned, then the serial rounds those statements formed. A round starts when a statement starts while no other statement is in flight, so N concurrent statements count as one round. A `db.batch` counts as one round, and each statement inside it counts separately. Work that runs after the response (`waitUntil`) is not in the table.

| Server  | Command                                                                                    | Where it counts                                                                                   |
| ------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| tstodon | `pnpm build && QUERY_COUNT=1 pnpm vp test run --project worker query-count --silent=false` | `packages/worker/server/query-count.bench.test.ts` patches the D1 binding inside the test isolate |
| cfwdon  | build the worker, then `just query-count`                                                  | `scripts/query_count/` wraps the built entry and runs `wrangler dev` on a seeded local D1         |

Setting `QUERY_COUNT_SQL=<label>` (tstodon) or passing the label as an argument (cfwdon) also lists each statement. On tstodon, a `+` marks a statement that starts a new round. The numbers come from local runs (Miniflare / `wrangler dev`), so they count round trips and do not time them. On the deployed Worker each serial round costs one D1 round trip.

## Results

Each cell gives statements / serial rounds before the response. "Before" is the branch base and "after" is this branch.

| Request                    | tstodon before | tstodon after |                cfwdon before | cfwdon after |
| -------------------------- | -------------: | ------------: | ---------------------------: | -----------: |
| `verify_credentials`       |          6 / 3 |         5 / 2 |                        6 / 2 |        6 / 2 |
| `home(20)`                 |         37 / 8 |        30 / 7 |                       43 / 7 |       32 / 6 |
| `public local(20)`         |         32 / 8 |        25 / 7 |                       40 / 6 |       29 / 5 |
| `public(20)`               |         33 / 7 |        26 / 6 |                       41 / 6 |       30 / 5 |
| `tag(20)`                  |         35 / 8 |        28 / 7 |                       15 / 4 |       15 / 4 |
| `list(20)`                 |         39 / 9 |        32 / 8 |                       44 / 9 |       33 / 8 |
| `status`                   |         32 / 9 |        25 / 8 |                       15 / 6 |       15 / 6 |
| `context(10 replies)`      |        88 / 37 |       41 / 13 | 49 / 28 (500 below the root) |       20 / 9 |
| `account`                  |          8 / 2 |         6 / 3 |                        3 / 2 |        3 / 2 |
| `account statuses(20)`     |        37 / 11 |       30 / 10 |                       18 / 7 |       18 / 7 |
| `relationships(2)`         |         12 / 2 |        12 / 2 |                        5 / 2 |        5 / 2 |
| `notifications(20)`        |         45 / 8 |        35 / 7 |                       48 / 7 |       48 / 7 |
| `bookmarks(20)`            |         33 / 7 |        26 / 6 |                       25 / 6 |       25 / 6 |
| `favourites(20)`           |         33 / 7 |        26 / 6 |                       25 / 6 |       25 / 6 |
| `conversations`            |         48 / 9 |        38 / 8 |                       19 / 5 |       19 / 5 |
| `POST status(tag+mention)` |       133 / 43 |       58 / 27 |                      25 / 12 |      25 / 12 |
| `POST favourite`           |        87 / 28 |       41 / 17 |                       20 / 9 |       19 / 9 |
| `POST unfavourite`         |         31 / 8 |        24 / 7 |                       18 / 9 |       18 / 9 |
| `POST reblog`              |        96 / 35 |       50 / 24 |                      39 / 19 |      37 / 14 |
| `POST unreblog`            |        37 / 11 |       30 / 10 |                      21 / 12 |      21 / 12 |
| `POST bookmark`            |        34 / 11 |       27 / 10 |                       23 / 9 |       23 / 9 |
| `POST follow`              |        36 / 19 |       27 / 10 |                        6 / 5 |        7 / 5 |
| `POST unfollow`            |         14 / 4 |        14 / 4 |                        5 / 5 |        5 / 5 |

On cfwdon's base, `GET /api/v1/statuses/:id/context` answered 500 for every status below a thread root, because of an ambiguous `id` column in the ancestor query. This branch fixes that.

## Run both servers side by side

<!-- derived-from #how-the-numbers-are-measured -->

`pnpm bench:compare` runs the scenario above against both servers in one go and prints one table. The reports above count each server with its own harness; this one also times them, so everything but the server is the same:

- **Runtime.** Both run under this repository's Wrangler, so on one workerd, each with its own deployed bindings and compatibility date.
- **Build.** tstodon's production build, and cfwdon's `worker-build --release`, the profile its deploy uses.
- **Metering.** One entry (`scripts/compare/entry.mjs`) wraps both built Workers and counts statements, rounds, rows, Durable Object requests and queue messages.
- **Requests.** One HTTP client sends the same requests to both and alternates which goes first. A row whose answers differ in length is reported as `DIFFERENT ANSWERS`.
- **Rate limits.** On in both, with limits high enough that no request is refused.

```sh
pnpm bench:compare                    # build both, 20 runs per request, 10 per write
pnpm bench:compare --no-build         # reuse both builds
pnpm bench:compare --d1-rtt 5         # delay each D1 call by 5 ms
pnpm bench:compare --noise 20000      # first add 20,000 unrelated statuses
pnpm bench:compare --only home --sql  # only matching requests, with their statements
pnpm bench:compare --server tstodon   # one server
```

cfwdon is read from `../cfwdon` (`--cfwdon <path>`, `--cfwdon-ref <ref>`), cloned to `.cache/compare/cfwdon` and built there, so its checkout is never written to and its uncommitted changes are not measured. The build needs `nix`.

Local D1 is in process and has no round trip, so without `--d1-rtt` the times are mostly the Worker's own work. With it, serial rounds dominate, as on a deployment. The delay is a model: it charges every call the same and does not queue concurrent ones.

### Side-by-side results

On an 18-core Mac, tstodon with the changes below and cfwdon `d3abf29`. Times are the median (p10-p90) in ms, of 20 runs without the delay and 10 with it; writes always 10. The public timelines ask for 15 entries because tstodon leaves replies out of them, as Mastodon does, and cfwdon does not.

| Request                    |          tstodon |           cfwdon |    tstodon, 5 ms D1 |     cfwdon, 5 ms D1 | tstodon stmts / rounds | cfwdon stmts / rounds | tstodon rows r / w | cfwdon rows r / w |
| -------------------------- | ---------------: | ---------------: | ------------------: | ------------------: | ---------------------: | --------------------: | -----------------: | ----------------: |
| `verify_credentials`       |    4.8 (4.5-5.4) |    5.0 (4.6-5.4) |    28.0 (27.4-28.3) |    21.4 (20.7-23.1) |                  5 / 2 |                 6 / 2 |              9 / 0 |             4 / 0 |
| `home(20)`                 | 11.7 (11.0-13.8) | 14.4 (13.4-16.4) |    81.1 (80.2-84.5) |    70.8 (67.0-73.0) |                 32 / 7 |                32 / 6 |           1002 / 0 |           741 / 0 |
| `public local(15)`         |   8.7 (8.4-11.5) | 13.0 (12.4-15.3) |    65.8 (61.3-66.6) |    63.5 (61.2-65.2) |                 26 / 6 |                28 / 5 |            620 / 0 |           470 / 0 |
| `public(15)`               |   9.1 (8.6-12.1) | 13.2 (12.6-14.9) |    64.4 (62.4-66.9) |    63.9 (61.8-66.0) |                 27 / 5 |                29 / 5 |            620 / 0 |           470 / 0 |
| `tag(20)`                  |    9.3 (8.8-9.8) |   9.2 (8.6-10.9) |    73.3 (70.1-74.9) |    42.6 (39.8-44.5) |                 29 / 6 |                15 / 4 |            241 / 0 |           147 / 0 |
| `list(20)`                 | 11.0 (10.7-14.8) | 13.9 (13.5-15.8) |    81.0 (77.2-82.4) |    85.1 (82.8-88.2) |                 32 / 7 |                33 / 8 |           1007 / 0 |           704 / 0 |
| `status`                   |    8.0 (7.5-9.0) |    8.5 (8.1-8.8) |    71.1 (69.8-72.5) |    56.6 (53.8-58.7) |                 26 / 7 |                15 / 6 |             62 / 0 |            26 / 0 |
| `context(10 replies)`      | 10.8 (10.4-11.8) |  10.5 (9.9-12.8) | 120.7 (117.5-123.5) |    74.3 (69.4-77.6) |                42 / 12 |                20 / 9 |            566 / 0 |           355 / 2 |
| `account`                  |    5.1 (4.8-5.7) |    4.4 (4.0-5.2) |    35.1 (33.8-36.5) |    20.2 (18.4-21.7) |                  6 / 3 |                 3 / 2 |             14 / 0 |             2 / 0 |
| `account statuses(20)`     |   9.6 (9.2-10.1) |    8.7 (8.2-9.1) |    89.1 (86.0-91.5) |    64.2 (63.6-67.1) |                 31 / 9 |                18 / 7 |            795 / 0 |           449 / 0 |
| `relationships(2)`         |    4.5 (4.3-5.0) |    5.1 (4.9-6.0) |    21.0 (19.9-23.1) |    28.9 (26.9-29.9) |                 12 / 2 |                 5 / 2 |             21 / 0 |             6 / 0 |
| `notifications(20)`        |  10.2 (9.8-10.6) | 14.9 (14.1-18.1) |    90.9 (87.7-91.6) |    73.1 (67.7-74.8) |                 36 / 7 |                39 / 6 |            638 / 0 |           272 / 0 |
| `bookmarks(20)`            |    8.2 (7.9-8.8) |   9.3 (8.9-10.7) |    65.1 (63.3-67.0) |    65.2 (62.3-66.6) |                 27 / 6 |                25 / 6 |            251 / 0 |           142 / 0 |
| `favourites(20)`           |   8.5 (7.9-13.2) |   9.5 (9.1-12.4) |    65.2 (59.8-67.0) |    65.4 (62.6-66.8) |                 27 / 6 |                25 / 6 |            251 / 0 |           142 / 0 |
| `conversations`            | 10.5 (10.1-12.1) |    8.6 (8.3-9.1) | 105.0 (102.6-106.0) |    50.4 (49.2-52.1) |                 39 / 8 |                20 / 5 |            249 / 0 |           113 / 0 |
| `POST status(tag+mention)` | 23.4 (22.6-24.7) | 15.7 (14.3-19.2) | 239.5 (238.1-245.6) | 103.0 (100.0-106.4) |                64 / 28 |               25 / 12 |           246 / 42 |           62 / 31 |
| `POST favourite`           | 16.7 (15.4-25.2) |    9.1 (8.7-9.4) | 135.3 (132.2-137.9) |    70.5 (68.7-73.0) |                42 / 15 |                19 / 9 |           163 / 16 |            30 / 6 |
| `POST reblog`              | 22.4 (21.5-31.4) | 13.7 (12.8-15.4) | 202.5 (196.9-206.9) | 122.2 (116.7-124.7) |                52 / 23 |               37 / 14 |           211 / 32 |           85 / 15 |
| `POST bookmark`            |    9.3 (8.9-9.6) |  10.7 (9.6-10.8) |    87.7 (86.3-90.2) |    74.7 (71.2-76.3) |                 28 / 9 |                23 / 9 |             80 / 7 |            30 / 4 |
| `POST follow`              |  10.2 (9.6-11.3) |    6.6 (6.4-7.0) |    83.8 (82.1-86.6) |    36.4 (34.4-37.7) |                27 / 11 |                 6 / 5 |            40 / 17 |            7 / 10 |

Without the delay, tstodon is faster on home, public and list timelines and on notifications. cfwdon is faster on posting, favouriting, boosting and following. With 5 ms per D1 call, cfwdon is level or ahead on every row but `list` and `relationships`, most likely because it waits on D1 fewer times in a row (inferred from the rounds, not profiled).

Read the rounds as a lower bound on that wait. A round starts only when no statement is in flight, so a chain of statements that overlaps another one counts once: `verify_credentials` is 2 rounds on both servers and still differs in time. The delay also changes what overlaps, so a write's rounds differ between runs with and without it. The rounds in this table are from the run without the delay, and those in the next table from runs with it.

### Round trips removed with it

- **One token lookup per write.** The body limit replaces the request, and the memoized authentication was keyed on the request, so every request with a body looked its token up twice. `keepAuthentication` carries it over (`authenticate-once.test.ts`).
- **A status and its media ids in one batch.** `readStatusById` read them one after the other.
- **Policy and muted conversation at once.** A notification's two independent checks ran in series.
- **Filters with the render.** Timelines read the viewer's filters after rendering the page, in a round of their own.

tstodon before and after, 5 ms per D1 call, medians of 10 runs (min-max) from alternating builds. Requests not listed kept their rounds and their time.

| Request                    |    Before, ms |     After, ms |  Rounds |
| -------------------------- | ------------: | ------------: | ------: |
| `home(20)`                 |    87 (84-92) |    80 (78-82) |   8 → 7 |
| `public local(15)`         |    73 (69-78) |    64 (62-67) |   7 → 6 |
| `public(15)`               |    70 (68-76) |    66 (62-68) |   6 → 5 |
| `tag(20)`                  |    79 (74-83) |    72 (70-78) |   7 → 6 |
| `list(20)`                 |    89 (86-92) |    79 (76-84) |   8 → 7 |
| `status`                   |    79 (76-82) |    70 (68-72) |   8 → 7 |
| `context(10 replies)`      | 127 (123-129) | 121 (117-125) | 13 → 12 |
| `account statuses(20)`     |   95 (93-100) |    88 (87-91) |  10 → 9 |
| `POST status(tag+mention)` | 262 (257-268) | 239 (237-244) | 29 → 25 |
| `POST favourite`           | 157 (154-161) | 135 (133-139) | 19 → 15 |
| `POST reblog`              | 223 (219-233) | 201 (192-207) | 24 → 20 |
| `POST bookmark`            | 102 (100-118) |    86 (82-90) |  11 → 9 |
| `POST follow`              |   93 (90-100) |    83 (80-87) | 12 → 11 |

## Changes on this branch

### New in both servers: one recursive query for the reply tree

Both servers used to walk a thread's descendants one level at a time. tstodon spent about 3 serial rounds per level and cfwdon spent 3. Both now run one recursive CTE that walks local replies (by `in_reply_to_id`) and remote replies (by `in_reply_to_uri`) together. The statuses then load in one concurrent round.

- tstodon. `prisma/sql/listThreadDescendantIds.sql` kept the old breadth-first order, sorted by id within each level, at the time; it now walks Mastodon's depth-first `ORDER BY path` order and stops at the limit (DM-8 in `docs/planning/open-todos.md`). Ancestors and descendants now load concurrently. A plan test checks that the query seeks `statuses` and `remote_statuses`.
- cfwdon. `LOCAL_REPLY_TREE_CTE` lives in `statuses/store_local.rs`. The existing level-by-level walk now runs in memory, so a hidden status still hides its replies. `scripts/check_query_plans.py` runs the ancestor and tree queries as they appear in the source file, on a mixed local and remote thread.

### Taken by tstodon from cfwdon

- **Work after the response.** cfwdon queues side effects with `deferred.rs` and drains them under `wait_until`. tstodon now does the same with `afterResponse` (`server/after-response.ts`). The queue is an AsyncLocalStorage scope that the first middleware opens and starts under `waitUntil` from `cloudflare:workers` once the handler returns. Notification stream renders, Web Push fan-out, a new note's stream event and its fan-out sends now run there. A new note is also rendered once instead of twice.
- **Isolate cache for custom emojis.** Like cfwdon's `custom_emojis/store.rs`, the emoji rows stay in the isolate for 60 s, and the store's own writes clear them. This removes one serial round from almost every rendering request.
- **Concurrent independent reads.** cfwdon's notification collectors read in concurrent waves. tstodon's notification screening read one row at a time, and each independent group now runs as one round.

### Taken by cfwdon from tstodon

- **Render embedded targets from the batch.** tstodon renders a page's boost and reply targets from batched preloads. cfwdon's preload covered remote boost targets, but each local boost target was looked up again one statement at a time: owner, media, reply author, poll, mentions and quote count. The second preload wave now loads those for all local targets at once. This saves one serial round and 11 statements on a home page with boosts, and 5 rounds on `POST reblog`.

### Measurement in both servers

Both repositories now include the same scenario and row format. Run either one before and after a change to a hot path.

## Billed quota usage

The tables above count round trips. What runs out first on Workers Paid is the included usage, so this section counts what each request bills.

| Meter                   | Included per month | What counts                                                                                          |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| D1 rows read            | 25 billion         | Every row a statement scans, index rows included. A query that returns 20 rows can read 40,000.      |
| D1 rows written         | 50 million         | Every inserted, updated or deleted row, plus each index entry and each row a trigger writes.         |
| Durable Object requests | 1 million          | Each stub fetch or RPC call, each alarm, and incoming WebSocket messages at 20:1.                    |
| Durable Object duration | 400,000 GB-s       | Wall time while a DO is in memory. A socket accepted without the Hibernation API keeps it in memory. |
| Queue operations        | 1 million          | Three per message (write, read, delete).                                                             |
| Workflow steps          | 500,000            | Each `step.do` and `step.sleep`.                                                                     |

### How it is measured

The query-count report (see [How the numbers are measured](#how-the-numbers-are-measured)) also reads `meta.rows_read` and `meta.rows_written` of every D1 result and counts calls on the Durable Object, Queue, KV and Workflow bindings. These totals include work that runs after the response, because that work is billed too. A second run seeds 20,000 unrelated public local statuses (each favourited) and 20,000 remote statuses, and reports which requests read more. A read path whose rows grow with unrelated data scans instead of seeking, and becomes the dominant cost as an instance grows.

Run it with `QUERY_COUNT_NOISE=20000` (tstodon) or `NOISE=20000 just query-count` (cfwdon).

### Results

"Before" is the branch after the round-trip changes above and before the quota work; each cell gives before → after when the value changed. DO / queue are Durable Object requests / Queue messages. Rate limiting is enabled in these runs.

| Request                    | tstodon rows read | tstodon rows read, noise | tstodon rows written | tstodon DO / queue | cfwdon rows read | cfwdon rows read, noise | cfwdon rows written | cfwdon DO / queue |
| -------------------------- | ----------------: | -----------------------: | -------------------: | -----------------: | ---------------: | ----------------------: | ------------------: | ----------------: |
| `verify_credentials`       |            18 → 9 |                   18 → 9 |                    0 |          1/0 → 0/0 |                4 |                       4 |                   0 |         1/0 → 0/0 |
| `home(20)`                 |        1250 → 918 |               1253 → 919 |                    0 |          1/0 → 0/0 |              741 |                     742 |                   0 |         1/0 → 0/0 |
| `public local(20)`         |        1070 → 757 |              21000 → 708 |                    0 |          1/0 → 0/0 |              554 |                     710 |                   0 |         1/0 → 0/0 |
| `public(20)`               |        1070 → 757 |                831 → 587 |                    0 |          1/0 → 0/0 |              554 |                     870 |                   0 |         1/0 → 0/0 |
| `tag(20)`                  |         377 → 228 |              40377 → 228 |                    0 |          1/0 → 0/0 |              147 |             40148 → 146 |                   0 |         1/0 → 0/0 |
| `list(20)`                 |        1286 → 981 |               1287 → 981 |                    0 |          1/0 → 0/0 |              704 |                     705 |                   0 |         1/0 → 0/0 |
| `status`                   |          108 → 57 |                 108 → 57 |                    0 |          1/0 → 0/0 |               26 |                      26 |                   0 |         1/0 → 0/0 |
| `context(10 replies)`      |         728 → 561 |                729 → 561 |                    0 |          1/0 → 0/0 |              354 |                     354 |                   3 |         1/0 → 0/0 |
| `account`                  |           49 → 14 |                  49 → 14 |                    0 |          1/0 → 0/0 |                2 |                       2 |                   0 |         1/0 → 0/0 |
| `account statuses(20)`     |        1033 → 752 |               1033 → 752 |                    0 |          1/0 → 0/0 |        448 → 449 |               449 → 448 |                   0 |         1/0 → 0/0 |
| `relationships(2)`         |                21 |                       21 |                    0 |          1/0 → 0/0 |                6 |                       6 |                   0 |         1/0 → 0/0 |
| `notifications(20)`        |         893 → 617 |              20894 → 617 |                    0 |          1/0 → 0/0 |        319 → 286 |             20320 → 286 |                   0 |         1/0 → 0/0 |
| `bookmarks(20)`            |         368 → 243 |                368 → 243 |                    0 |          1/0 → 0/0 |              142 |                     142 |                   0 |         1/0 → 0/0 |
| `favourites(20)`           |         369 → 244 |                369 → 244 |                    0 |          1/0 → 0/0 |              142 |                     142 |                   0 |         1/0 → 0/0 |
| `conversations`            |         350 → 240 |                350 → 240 |                    0 |          1/0 → 0/0 |        108 → 107 |               107 → 108 |                   0 |         1/0 → 0/0 |
| `POST status(tag+mention)` |         326 → 189 |                326 → 189 |              33 → 34 |          3/3 → 3/1 |          85 → 63 |                 88 → 62 |                  35 |        13/1 → 1/1 |
| `POST favourite`           |         271 → 139 |                271 → 139 |              11 → 12 |          2/0 → 1/0 |          34 → 29 |                 34 → 29 |                  11 |         2/0 → 0/0 |
| `POST unfavourite`         |          111 → 62 |                 111 → 62 |                1 → 2 |          1/0 → 0/0 |               30 |                      30 |                   2 |         1/0 → 0/0 |
| `POST reblog`              |         353 → 174 |                353 → 174 |              27 → 29 |          3/2 → 3/1 |          79 → 74 |                 79 → 74 |                  21 |         2/0 → 1/0 |
| `POST unreblog`            |          146 → 78 |                 146 → 78 |              11 → 13 |          2/2 → 1/1 |          57 → 58 |                      58 |                   4 |         1/0 → 0/0 |
| `POST bookmark`            |          114 → 64 |                 114 → 64 |                    4 |          1/0 → 0/0 |               30 |                      30 |                   6 |         1/0 → 0/0 |
| `POST follow`              |           69 → 39 |                  69 → 39 |              14 → 16 |          2/0 → 2/0 |            7 → 8 |                   7 → 8 |                  10 |         2/0 → 1/0 |
| `POST unfollow`            |           23 → 25 |                  24 → 26 |                2 → 4 |          1/0 → 0/0 |                7 |                       7 |                   3 |         1/0 → 0/0 |

The remaining DO requests on writes are the rate limiter's exact buckets (one per write, by design) and stream publishes to an account that has a stream open.

### Changes, by meter

**D1 rows read**

- **Tag timelines walk the tag index (both).** The query used to scan `statuses` and join tags; it now starts from the tag's index rows, newest first, and stops after a bounded walk. With noise: tstodon 40,377 → 228 and cfwdon 40,148 → 146.
- **Counters from trigger-kept tables (tstodon).** Rendering an account or status counted its statuses, followers, favourites and boosts with `COUNT(*)`, which read one row per counted item on every render. `account_stats` and `status_stats` hold them instead, kept by triggers as cfwdon already did. `replies_count` is now a real count. This is most of tstodon's drop on read paths. It also removes the growth with noise: rendering the noise account read its 20,000 statuses for `statuses_count`, so the local public timeline went 21,000 → 708 and notifications 20,894 → 617.
- **Notification collectors seek (cfwdon).** Collectors filtered on a joined column, so each read scanned every favourite. Migration 136 indexes the notified account and quoted account columns: 20,320 → 286 with noise.
- **Context, both ways.** One recursive CTE replaces the level-by-level walk (see above).

**D1 rows written**

- **Fewer write indexes (cfwdon).** Migration 137 drops indexes no query used, and 138 adds the seeks a status delete's cascade needs.
- **Trade-off (tstodon).** The counter triggers add one to two written rows per favourite, boost or follow. At the included ratio (500 rows read per row written), that pays for itself once the counted rows are read once.
- **Remote status retention (tstodon, as cfwdon already did).** A cron slice deletes remote statuses older than `REMOTE_STATUS_RETENTION_DAYS` that nothing local references. It keeps the tables, and every scan over them, from growing without bound. cfwdon's purge now walks a keyset cursor (`(published_at, id) > cursor`, migration 134) instead of rescanning from the start on each slice.

**Durable Object requests**

- **Local-first rate limiting (both).** Every API request used to ask the rate-limit DO. High-volume buckets (`api_ip`, `api_token`, `api_account`, the inbox and federation buckets) now count in the isolate first. They ask the DO only once an isolate's unsent count could cross a quarter of the remaining headroom, sending the whole unsent count at once. Write buckets (statuses, media, follows, reports, sign-in, OAuth) still ask the DO on every hit, so their limits stay exact. GET requests went from 1 DO request to 0. The DO keeps one alarm, an hour after its last window ends, which deletes its storage. The Workers Rate Limiting binding was rejected: it only supports 10 s and 60 s periods and cannot follow per-instance limit overrides.
- **Publish only to streams someone holds (both).** The stream hub records the open subscriptions in D1 (`stream_subscriptions`). A publisher reads that table before calling a hub, so a post nobody streams costs no DO request. cfwdon's `POST status` went from 13 DO requests to 1.

**Durable Object duration**

- **SSE over a hibernating socket (tstodon, as cfwdon already did).** The SSE route opens a WebSocket to the hub and writes the SSE response itself. The hub accepts that socket with the Hibernation API, so an idle SSE client no longer keeps the hub in memory. Before, one always-connected client used about 330,000 of the 400,000 GB-s per month.

**Queue operations (tstodon)**

- **Skip fan-outs with no listener, and run the first page after the response.** A post nobody streams sends no fan-out message. When someone does, the first fan-out page runs under `waitUntil`, and only later pages and failures are queued. Link cards are unfurled after the response and queued only on a transient failure. `POST status` went from 3 messages to 1, the delivery expansion.
- **Run cron jobs in the cron invocation.** Most maintenance jobs run one page inline and queue only their next page. Expired polls and scheduled posts are queued only when a one-row read finds work. The estimate is about 5,500 messages a month down to about 120.
- **Trade-off.** A stream opened through another isolate can miss up to 5 s of events, because the listener lookup is cached for 5 s per isolate.

**Workflow steps (tstodon)**

- **One Workflow per activity.** Delivery used to start one Workflow per inbox, with several steps each. One instance now delivers an activity, 10 inboxes per step. An activity to 25 inboxes went from 83 steps to 5.

### Guards

- tstodon: `packages/worker/server/d1-budget.test.ts` runs in the normal test suite. It reads 12 GET endpoints, seeds 3,000 unrelated rows, and fails when any endpoint reads 200 or more extra rows. Reverting the tag index walk makes it fail with 6,000 extra rows.
- cfwdon: `scripts/check_query_plans.py` runs 43 queries from the source and fails when a hot query scans instead of seeking.

## Where each server still pays more

<!-- derived-from #results -->

| Area                                                | Cheaper server | Why                                                                                                                                                                                                                        |
| --------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Single status, tag, account statuses, conversations | cfwdon         | cfwdon renders through one two-wave preload. tstodon's `renderLocalStatuses` is still 7 to 8 serial rounds: reply and boost passes, then quotes, then two waves, then `presentedAccounts`, then move targets.              |
| Write paths                                         | cfwdon         | tstodon still screens and inserts a notification inline, and runs about 10 serial checks before the insert in `POST /statuses`. cfwdon builds notifications on read.                                                       |
| Auth                                                | tstodon        | One statement joins token, account, role and moderation, and the result is memoized per request. cfwdon also needs one statement but resolves the token again in the rate limiter (an isolate cache absorbs most of that). |
| Notifications                                       | about even     | cfwdon derives notifications from 13 collectors on every read. tstodon reads a table but loads the page's statuses twice.                                                                                                  |

Next steps, in order of expected payoff:

1. tstodon: flatten `renderLocalStatuses` into the two-wave shape cfwdon uses.
2. tstodon: move notification screening and insertion for favourites, boosts and follows after the response, as Mastodon does with its workers. Tests that read notifications right after the request would then need to wait for `waitUntil`. An undo sent right after the action could also run before the insert and leave a stale notification, so the insert has to check that the favourite, boost or follow still exists.
3. cfwdon: fill the boost-target embed preloads in `notifications/status_preload.rs` and `streaming_home_batch.rs`, which still look up local targets one by one.
4. cfwdon: record deferred work's D1 time in its own bucket. It is currently charged to the next request on the isolate, which feeds the load-shed heuristic (see Caveats in cfwdon's `api-latency.md`, which is not in this repository).
