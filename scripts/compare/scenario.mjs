// The scenario of packages/worker/server/query-count.bench.test.ts (and of
// cfwdon's scripts/query_count/scenario.mjs) as plain Mastodon API requests,
// so any server that signs in `people` can run it.

/** @typedef {import("./servers.mjs").Person} Person */
/** @typedef {{ who: Person, method: string, path: string, body?: Record<string, unknown> | undefined }} Call */
/** @typedef {{ label: string, call: (run: number) => Call, undo?: Call }} Step */

/** @type {Person[]} */
export const people = ["alice", "bob", "carol", "f1", "f2", "f3", "f4", "f5", "f6"].map(
  (name, index) => ({
    name,
    id: String(100_000_000_000_000_000n + BigInt(index)),
    username: `qc${name}`,
    token: `qctoken-${name}`,
  }),
);
const [alice, bob, carol, f1] = /** @type {[Person, Person, Person, Person]} */ (people);

/**
 * Build the scenario's follows, statuses, thread and list, and return the
 * requests to measure on it: reads first, then writes, each with the request
 * that restores what it changed.
 * @param {(call: Call) => Promise<any>} send answers the JSON body, and throws on a failure
 * @returns {Promise<{ reads: Step[], writes: Step[] }>}
 */
export const prepare = async (send) => {
  /**
   * @param {Person} who
   * @param {string} path
   * @param {Record<string, unknown>} [body]
   * @returns {Call}
   */
  const post = (who, path, body) => ({ who, method: "POST", path: `/api/v1/${path}`, body });
  /**
   * @param {Person} who
   * @param {Record<string, unknown>} body
   * @returns {Promise<string>}
   */
  const status = async (who, body) => (await send(post(who, "statuses", body))).id;

  for (const who of people) {
    await send({ who, method: "GET", path: "/api/v1/accounts/verify_credentials" });
  }
  await send(post(alice, `accounts/${bob.id}/follow`));
  await send(post(alice, `accounts/${carol.id}/follow`));
  for (const who of people.slice(3)) await send(post(who, `accounts/${alice.id}/follow`));
  /** @type {string[]} */
  const bobs = [];
  for (let n = 0; n < 15; n += 1) {
    const text = n % 3 === 0 ? `post ${n} #qctag @${alice.username}` : `post ${n}`;
    bobs.push(await status(bob, { status: text }));
  }
  for (const id of bobs.slice(0, 3)) await send(post(carol, `statuses/${id}/reblog`));
  for (const id of bobs.slice(0, 5)) {
    await send(post(carol, `statuses/${id}/favourite`));
    await send(post(alice, `statuses/${id}/favourite`));
    await send(post(alice, `statuses/${id}/bookmark`));
  }
  const root = await status(alice, { status: "thread root" });
  await send(post(bob, `statuses/${root}/favourite`));
  let parent = root;
  for (let n = 0; n < 10; n += 1) {
    parent = await status(n % 2 === 0 ? bob : carol, {
      status: `reply ${n}`,
      in_reply_to_id: parent,
    });
  }
  for (let n = 0; n < 3; n += 1) {
    await status(bob, { status: `@${alice.username} dm ${n}`, visibility: "direct" });
  }
  const list = (await send(post(alice, "lists", { title: "qc" }))).id;
  await send(post(alice, `lists/${list}/accounts`, { account_ids: [bob.id, carol.id] }));

  const target = bobs[14];
  /** @type {(label: string, path: string) => Step} */
  const read = (label, path) => ({
    label,
    call: () => ({ who: alice, method: "GET", path: `/api/v1/${path}` }),
  });
  /** @type {(label: string, path: string, undo: string) => Step} */
  const write = (label, path, undo) => ({
    label,
    call: () => post(alice, path),
    undo: post(alice, undo),
  });
  return {
    reads: [
      read("verify_credentials", "accounts/verify_credentials"),
      read("home(20)", "timelines/home?limit=20"),
      // 15: tstodon leaves the thread's replies out of the public timeline, as
      // Mastodon does, and cfwdon does not, so a page of 20 would differ in size.
      read("public local(15)", "timelines/public?local=true&limit=15"),
      read("public(15)", "timelines/public?limit=15"),
      read("tag(20)", "timelines/tag/qctag?limit=20"),
      read("list(20)", `timelines/list/${list}?limit=20`),
      read("status", `statuses/${target}`),
      read("context(10 replies)", `statuses/${root}/context`),
      read("account", `accounts/${bob.id}`),
      read("account statuses(20)", `accounts/${bob.id}/statuses?limit=20`),
      read("relationships(2)", `accounts/relationships?id[]=${bob.id}&id[]=${carol.id}`),
      read("notifications(20)", "notifications?limit=20"),
      read("bookmarks(20)", "bookmarks?limit=20"),
      read("favourites(20)", "favourites?limit=20"),
      read("conversations", "conversations"),
    ],
    writes: [
      {
        label: "POST status(tag+mention)",
        call: (run) => post(alice, "statuses", { status: `hello ${run} #qctag @${bob.username}` }),
      },
      write("POST favourite", `statuses/${target}/favourite`, `statuses/${target}/unfavourite`),
      write("POST reblog", `statuses/${target}/reblog`, `statuses/${target}/unreblog`),
      write("POST bookmark", `statuses/${target}/bookmark`, `statuses/${target}/unbookmark`),
      write("POST follow", `accounts/${f1.id}/follow`, `accounts/${f1.id}/unfollow`),
    ],
  };
};
