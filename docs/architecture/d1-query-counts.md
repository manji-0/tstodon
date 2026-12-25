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

On an 18-core Mac with an idle CPU, tstodon `f6772503` and cfwdon `9c7f503`. Times are the median (p10-p90) in ms, of one pass of 20 runs without the delay (writes 10) and two passes of 10 with it. The public timelines ask for 15 entries because tstodon leaves replies out of them, as Mastodon does, and cfwdon does not.

| Request                    |          tstodon |           cfwdon | tstodon, 5 ms D1 |  cfwdon, 5 ms D1 | tstodon stmts / rounds | cfwdon stmts / rounds | tstodon rows r / w | cfwdon rows r / w |
| -------------------------- | ---------------: | ---------------: | ---------------: | ---------------: | ---------------------: | --------------------: | -----------------: | ----------------: |
| `verify_credentials`       |    5.3 (4.3-7.2) |    5.4 (4.4-6.6) | 22.8 (21.2-23.9) | 25.5 (22.9-27.5) |                  5 / 2 |                 6 / 2 |              9 / 0 |             4 / 0 |
| `home(20)`                 |    8.7 (8.2-9.9) | 11.5 (10.5-12.7) | 53.2 (48.4-55.6) | 58.4 (55.5-67.2) |                 32 / 4 |                29 / 4 |           1071 / 0 |           542 / 0 |
| `public local(15)`         |    6.3 (5.8-6.6) | 12.0 (10.7-12.9) | 32.9 (30.4-35.0) | 71.0 (61.5-77.3) |                 26 / 3 |                28 / 5 |            644 / 0 |           469 / 0 |
| `public(15)`               |    6.2 (5.9-7.1) | 11.4 (10.1-14.3) | 31.9 (28.2-35.7) | 64.0 (56.7-72.4) |                 27 / 3 |                29 / 5 |            644 / 0 |           469 / 0 |
| `tag(20)`                  |    6.6 (6.0-8.1) |   8.4 (7.2-10.1) | 32.6 (27.8-35.5) | 48.4 (39.8-51.5) |                 28 / 3 |                15 / 4 |            254 / 0 |           140 / 0 |
| `list(20)`                 |    7.9 (7.4-9.2) | 11.1 (10.5-13.5) | 50.6 (45.4-53.0) | 65.7 (58.3-74.0) |                 31 / 4 |                30 / 5 |           1025 / 0 |           551 / 0 |
| `status`                   |    6.6 (6.1-8.0) |    7.9 (7.0-9.6) | 32.9 (31.6-35.8) | 30.1 (27.8-31.5) |                 27 / 3 |                10 / 2 |             65 / 0 |            19 / 0 |
| `context(10 replies)`      |    7.3 (6.6-8.4) |   9.4 (7.6-10.1) | 58.7 (56.7-60.1) | 54.7 (51.8-57.9) |                 39 / 6 |                17 / 6 |            510 / 0 |           353 / 2 |
| `account`                  |    6.1 (5.3-7.5) |    6.3 (5.1-7.8) | 22.5 (21.7-23.8) | 22.4 (19.9-23.5) |                  6 / 2 |                 3 / 2 |             14 / 0 |             2 / 0 |
| `account statuses(20)`     |    7.1 (6.5-9.8) |    7.8 (7.1-8.9) | 42.4 (40.3-45.3) | 54.9 (52.9-57.3) |                 28 / 4 |                16 / 5 |            800 / 0 |           399 / 0 |
| `relationships(2)`         |    6.4 (5.0-7.4) |    7.1 (6.2-8.7) | 23.2 (22.0-24.0) | 30.4 (28.1-32.4) |                 12 / 2 |                 5 / 2 |             21 / 0 |             6 / 0 |
| `notifications(20)`        |    6.7 (6.2-7.3) | 12.8 (11.4-14.9) | 51.2 (48.4-52.9) | 81.0 (69.5-85.3) |                 37 / 5 |                39 / 6 |            673 / 0 |           264 / 0 |
| `bookmarks(20)`            |    6.8 (5.5-7.7) |   7.8 (6.6-10.0) | 42.3 (38.4-43.7) | 45.3 (39.5-50.9) |                 27 / 4 |                15 / 4 |            264 / 0 |           144 / 0 |
| `favourites(20)`           |    6.1 (5.6-6.9) |    7.0 (6.3-7.8) | 40.8 (34.6-43.2) | 45.1 (41.7-47.5) |                 27 / 4 |                15 / 4 |            264 / 0 |           144 / 0 |
| `conversations`            |    6.7 (6.2-8.8) |    8.1 (6.9-9.7) | 49.4 (47.4-51.1) | 55.9 (49.9-57.9) |                 35 / 5 |                20 / 5 |            233 / 0 |           108 / 0 |
| `POST status(tag+mention)` | 33.4 (28.8-38.5) | 30.5 (16.7-34.4) | 71.3 (69.5-75.2) | 52.5 (48.4-57.6) |                 63 / 7 |                21 / 5 |           250 / 42 |           61 / 31 |
| `POST favourite`           | 22.9 (19.2-29.3) | 16.5 (15.2-18.2) | 43.3 (39.8-45.2) | 46.7 (43.5-48.7) |                 41 / 5 |                16 / 5 |           165 / 16 |            26 / 6 |
| `POST reblog`              | 33.3 (30.9-41.4) | 29.2 (25.8-30.1) | 62.4 (55.2-66.6) | 74.9 (66.8-77.4) |                 50 / 6 |                34 / 7 |           211 / 32 |           75 / 15 |
| `POST bookmark`            | 14.5 (13.6-16.5) |  19.7 (7.7-22.8) | 42.4 (40.7-43.6) | 56.9 (54.8-60.2) |                 28 / 4 |                20 / 6 |             79 / 7 |            26 / 4 |
| `POST follow`              | 17.3 (15.8-19.2) | 13.7 (12.1-15.7) | 42.7 (39.8-50.7) | 39.2 (34.9-41.0) |                 26 / 5 |                 6 / 5 |            40 / 17 |            7 / 10 |

With 5 ms per D1 call, cfwdon is faster on `POST status`, `status`, `POST follow` and `context`, `account` is even, and tstodon is faster on the other 15. Without the delay, cfwdon is still faster on posting, favouriting, boosting and following, where tstodon runs more statements. tstodon reads more rows on every request.

Read the rounds as a lower bound on that wait. A round starts only when no statement is in flight, so a chain of statements that overlaps another one counts once: `verify_credentials` is 2 rounds on both servers and still differs in time. The delay also changes what overlaps, so a write's rounds differ between runs with and without it. The rounds in this table are from the run without the delay, and those in the next table from runs with it.

### Round trips removed first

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

### Concurrent reads as one call

A page renders from about twenty reads started together, and each was a D1 call of its own. `readBatching` (`server/read-batching.ts`, installed by `app/middleware/00.read-batching.ts`) gives each request a `DB` that sends the reads started at the same moment as one `db.batch`, so the stores keep one function per read. Only statements that read are held back; when a batch fails, each of its reads runs alone, so one that fails fails alone.

That pays only for reads that start together, so the rest of the change is about starting them together:

- **Render in fewer waves.** `renderLocalStatuses` reads what statuses and accounts render from in one round, and a page query returns its media ids and mentioned accounts with its rows.
- **A post's writes in one batch.** `POST /statuses` inserts the status, its mentions and its quote policy together, and renders the answer while it notifies and enqueues.
- **Checks side by side.** Favourites, boosts and follows run their independent checks at once.

tstodon before (`6e816884`) and after (`e6433d0f`), 5 ms per D1 call, medians (p10-p90) of 20 samples from interleaved builds. The answers have the same length.

| Request                    |          Before, ms |         After, ms | Change |  Rounds |          Rows r / w |
| -------------------------- | ------------------: | ----------------: | -----: | ------: | ------------------: |
| `verify_credentials`       |    28.2 (27.1-30.0) |  21.2 (20.4-22.2) |   −25% |   2 → 2 |               9 / 0 |
| `home(20)`                 |    83.2 (79.7-85.7) |  49.4 (46.3-52.9) |   −41% |   7 → 4 | 1002 / 0 → 1072 / 0 |
| `public local(15)`         |    67.1 (63.1-70.9) |  30.7 (29.3-32.6) |   −54% |   6 → 3 |   620 / 0 → 644 / 0 |
| `public(15)`               |    66.5 (63.5-69.3) |  30.9 (28.2-32.1) |   −53% |   5 → 3 |   620 / 0 → 644 / 0 |
| `tag(20)`                  |    73.6 (67.4-76.1) |  30.1 (28.5-32.1) |   −59% |   6 → 3 |   241 / 0 → 254 / 0 |
| `list(20)`                 |    84.3 (80.4-85.6) |  49.1 (46.6-50.7) |   −42% |   7 → 4 | 1007 / 0 → 1026 / 0 |
| `status`                   |    72.8 (69.9-78.4) |  38.3 (34.4-40.2) |   −47% |   7 → 4 |     62 / 0 → 65 / 0 |
| `context(10 replies)`      | 124.6 (120.2-130.2) |  72.4 (68.6-76.3) |   −42% |  12 → 8 |   566 / 0 → 581 / 0 |
| `account`                  |    36.6 (35.2-40.5) |  20.5 (19.6-21.7) |   −44% |   3 → 2 |              14 / 0 |
| `account statuses(20)`     |    91.9 (88.3-95.8) |  39.5 (38.5-41.3) |   −57% |   9 → 4 |   795 / 0 → 800 / 0 |
| `relationships(2)`         |    21.3 (19.2-22.3) |  20.9 (19.8-22.3) |    −2% |   2 → 2 |              21 / 0 |
| `notifications(20)`        |    91.1 (87.3-96.1) |  48.2 (45.6-50.5) |   −47% |   7 → 5 |   638 / 0 → 673 / 0 |
| `bookmarks(20)`            |    67.4 (64.1-69.3) |  38.6 (36.4-42.4) |   −43% |   6 → 4 |   251 / 0 → 264 / 0 |
| `favourites(20)`           |    66.5 (61.4-71.4) |  38.9 (35.2-41.2) |   −41% |   6 → 4 |   251 / 0 → 264 / 0 |
| `conversations`            |  102.3 (98.1-105.3) |  53.6 (50.0-55.4) |   −48% |   8 → 6 |   249 / 0 → 255 / 0 |
| `POST status(tag+mention)` | 237.2 (226.5-245.3) |  92.1 (90.1-96.2) |   −61% | 25 → 12 | 246 / 42 → 250 / 42 |
| `POST favourite`           | 134.4 (129.6-141.9) |  67.5 (64.8-71.8) |   −50% |  15 → 9 | 163 / 16 → 169 / 16 |
| `POST reblog`              | 196.0 (192.1-211.4) | 94.5 (88.4-100.2) |   −52% | 20 → 11 |            211 / 32 |
| `POST bookmark`            |    87.4 (82.9-92.4) |  45.0 (43.3-47.3) |   −49% |   9 → 5 |     80 / 7 → 83 / 7 |
| `POST follow`              |    83.2 (80.6-88.4) |  59.4 (57.5-61.7) |   −29% |  11 → 8 |             40 / 17 |

### Fewer rounds to act on a status

What still ran in series was mostly around a write: finding the status, checking that the viewer may see it, writing, then deciding whether to notify in three or four rounds.

- **A notification is decided in one round** (`judgeNotification`), and beside the write for a favourite, a boost and a follow (`judgeAhead`). Its row is still stored before the response. A mention waits for its post, whose thread and mentions the checks read.
- **A status brings its author's standing and block with it** (`findShownStatusAnywhere`).
- **A single status renders beside its visibility check.** A refused one costs the render's reads.
- **An activity is signed beside the notification's insert**, and stored after it: writes stay in order. [The next change](#a-posts-notifications-and-create-in-one-batch) puts both in one batch.
- **Threads and conversations render the statuses they hold** instead of reading them again.

tstodon before (`c2a0afa3`) and after (`f6772503`), 5 ms per D1 call, medians (p10-p90) of 20 samples from interleaved builds. Requests not listed kept their rounds. The answers have the same length.

| Request                    |        Before, ms |        After, ms | Change | Rounds |
| -------------------------- | ----------------: | ---------------: | -----: | -----: |
| `status`                   |  39.6 (37.7-42.4) | 32.9 (31.6-35.8) |   −17% |  4 → 3 |
| `context(10 replies)`      |  71.8 (68.9-74.4) | 58.7 (56.7-60.1) |   −18% |  8 → 6 |
| `conversations`            |  57.3 (51.9-59.5) | 49.4 (47.4-51.1) |   −14% |  6 → 5 |
| `POST status(tag+mention)` | 99.1 (95.5-101.9) | 71.3 (69.5-75.2) |   −28% | 12 → 7 |
| `POST favourite`           |  70.8 (67.8-73.2) | 43.3 (39.8-45.2) |   −39% |  9 → 5 |
| `POST reblog`              | 99.1 (93.9-101.6) | 62.4 (55.2-66.6) |   −37% | 11 → 6 |
| `POST bookmark`            |  49.0 (46.5-50.9) | 42.4 (40.7-43.6) |   −14% |  5 → 4 |
| `POST follow`              |  61.2 (58.5-64.7) | 42.7 (39.8-50.7) |   −30% |  8 → 5 |

The same range moved the Worker from Prisma TypedSQL to Drizzle. Compiling a statement on every call made most requests 5% to 16% slower without the delay; [compiling it once](./drizzle-conventions.md#write-a-statement) leaves reads about 5% (0.1 to 0.7 ms) slower than before the move.

### A post's notifications and `Create` in one batch

After the note was stored, a post still ran four rounds in series: the checks and the render, a second read for what the checks had found, the notification, then the `Create`. They are two now.

- **A mention's status is read with the other policy checks.** `notificationDisposition` used to read it afterwards, to learn whether it is direct. A mention whose sender the recipient follows now reads it for nothing, in the same round.
- **A note's mentions and their accounts are read at once** (`loadNotesMentions`).
- **The mentions' notifications go in one batch with the `Create`** (`judgedWrites`), and a boost's notification with its `Announce`. Several mentions are decided at once. When the batch fails, the activity is stored without them and each notification is recorded on its own (`mention-notification-batch.test.ts`).

tstodon before (`d138b559`) and after (`37747dc7`), and cfwdon `9c7f503`, medians (p10-p90) from interleaved builds, of 20 samples with the delay and 10 without. Compare the columns with each other and not with the tables above, which are from another run.

| Request                              |       Before, ms |        After, ms |       cfwdon, ms | Rounds |
| ------------------------------------ | ---------------: | ---------------: | ---------------: | -----: |
| `POST status(tag+mention)`, 5 ms D1  | 62.2 (59.8-64.6) | 47.2 (45.4-50.9) | 41.4 (38.1-44.6) |  7 → 6 |
| `POST status(tag+mention)`, no delay | 14.5 (12.9-15.9) | 14.2 (13.3-16.2) | 12.7 (11.7-14.7) |  7 → 6 |
| `POST reblog`, 5 ms D1               | 55.9 (52.0-65.5) | 55.3 (51.7-67.0) | 66.7 (62.4-80.6) |  6 → 5 |

The rounds show one fewer for the post, but it waits for two fewer: the last one counted is the notification's stream event, which starts as the response leaves. A boost takes no less time: its answer renders beside the `Announce`, and that render took two rounds, because it read the boosted status again. [The next change](#a-boost-renders-the-status-it-holds) removes that read.

### A boost renders the status it holds

A boost reads the boosted status to decide whether it may be boosted. The answer's render then read it again, and only after that what the status renders from. The request now hands the renderer the status it holds, local or remote (`held` of `mastodonStatus`), also when it answers the boost the account already has. `boost-render-reads.test.ts` checks that the status is read once and that the answer matches the boost fetched afterwards.

tstodon before (`6680f4d3`) and after (`963f88bb`), and cfwdon `9c7f503`, medians (p10-p90) from interleaved builds, of 20 samples with the delay and 10 without. The answers have the same length before and after.

| Request                 |       Before, ms |        After, ms |       cfwdon, ms |
| ----------------------- | ---------------: | ---------------: | ---------------: |
| `POST reblog`, 5 ms D1  | 52.3 (50.0-56.4) | 46.0 (44.2-48.3) | 65.1 (63.1-66.5) |
| `POST reblog`, no delay | 12.4 (12.3-15.3) | 12.4 (11.7-14.6) | 10.9 (10.0-12.0) |

The answer waits for five reads and writes in series instead of six: the token, the status, the checks, the insert, and the render beside the `Announce`. The benchmark's round count rises from 5 to 6 all the same. It counts a round when no other statement is running: the second read used to overlap the `Announce`, and the round now counted last is the notification's stream event, which starts as the response leaves.

### Not done: notifications after the response

Mastodon notifies from its workers, after the response. tstodon decides a favourite's or a follow's notification beside storing it, and records it beside rendering the answer, so the answer waits for no extra round. To see the most that moving this work could save, a build with it removed was timed against the current one (`82fbddd2`, medians (p10-p90) of 10 samples from interleaved builds):

| Request                    | With notifications, ms |      Without, ms |
| -------------------------- | ---------------------: | ---------------: |
| `POST favourite`, 5 ms D1  |       34.3 (33.2-35.7) | 34.1 (30.8-34.6) |
| `POST follow`, 5 ms D1     |       33.1 (30.9-34.3) | 32.3 (31.2-33.2) |
| `POST favourite`, no delay |         8.7 (7.9-10.2) |    5.8 (5.4-6.1) |
| `POST follow`, no delay    |          6.9 (6.4-7.2) |    5.4 (5.2-6.0) |

With a 5 ms D1 round trip, less than 1 ms is all there is to gain. In exchange, an undo sent right after the action could run before the insert and leave a stale notification. The work stays before the response.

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

| Area          | Cheaper server | Why                                                                                                                                                                                                                        |
| ------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversations | cfwdon         | Both take 5 serial rounds; tstodon runs nearly twice the statements.                                                                                                                                                       |
| Write paths   | cfwdon         | tstodon still screens and inserts a notification inline, so a favourite, boost or follow runs more statements than on cfwdon, which builds notifications on read. `POST status` runs 64 statements to cfwdon's 21.         |
| Auth          | tstodon        | One statement joins token, account, role and moderation, and the result is memoized per request. cfwdon also needs one statement but resolves the token again in the rate limiter (an isolate cache absorbs most of that). |
| Notifications | about even     | cfwdon derives notifications from 13 collectors on every read. tstodon reads a table but loads the page's statuses twice.                                                                                                  |

Next steps, in order of expected payoff:

1. cfwdon: fill the boost-target embed preloads in `notifications/status_preload.rs` and `streaming_home_batch.rs`, which still look up local targets one by one.
2. cfwdon: record deferred work's D1 time in its own bucket. It is currently charged to the next request on the isolate, which feeds the load-shed heuristic (see Caveats in cfwdon's `api-latency.md`, which is not in this repository).
