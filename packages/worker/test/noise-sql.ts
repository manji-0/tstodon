/**
 * n statuses by an account nobody in the scenario follows (with a favourite
 * each, a notification for another account per ten) and n remote statuses by
 * an unfollowed actor, all older than the scenario. A request whose rows read
 * grows with n reads rows it does not show. Shared by the query-count report,
 * the D1 budget test and `pnpm bench:compare`.
 */
export const noiseSql = (
  n: number,
  noiseAccountId: string,
  favouriterId: string,
): { sql: string; params: string[] }[] => {
  const series = `WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM series WHERE n < ${n})`;
  return [
    {
      sql: `${series} INSERT INTO statuses (id, account_id, kind, content_text, content_html, visibility, sensitive, spoiler_text, created_at, updated_at)
       SELECT printf('noise%07d', n), ?, 'LocalNote', 'noise', '<p>noise</p>', 'public', 0, '',
              strftime('%Y-%m-%dT%H:%M:%fZ', '2020-01-01', '+' || n || ' seconds'),
              strftime('%Y-%m-%dT%H:%M:%fZ', '2020-01-01', '+' || n || ' seconds')
       FROM series`,
      params: [noiseAccountId],
    },
    {
      sql: `${series} INSERT INTO favourites (id, account_id, local_status_id, created_at)
       SELECT printf('noisefav%07d', n), ?, printf('noise%07d', n), '2020-01-02T00:00:00.000Z' FROM series`,
      params: [favouriterId],
    },
    {
      sql: `${series} INSERT INTO notifications (id, account_id, from_account_id, kind, status_id, created_at)
       SELECT printf('noisenotif%07d', n), ?, ?, 'favourite', printf('noise%07d', n), '2020-01-02T00:00:00.000Z'
       FROM series WHERE n % 10 = 0`,
      params: [noiseAccountId, favouriterId],
    },
    {
      sql: `INSERT INTO remote_actors (actor_uri, username, domain, inbox_uri, fetched_at)
       VALUES ('https://noise.example/users/n', 'n', 'noise.example', 'https://noise.example/inbox',
               '2020-01-01T00:00:00.000Z')`,
      params: [],
    },
    {
      sql: `${series} INSERT INTO remote_statuses (id, actor_uri, object_uri, content_html, visibility, published_at, created_at, updated_at, media_json, tags_indexed)
       SELECT printf('rnoise%07d', n), 'https://noise.example/users/n', printf('https://noise.example/statuses/%d', n),
              '<p>noise</p>', 'public', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', '[]', 1
       FROM series`,
      params: [],
    },
  ];
};
