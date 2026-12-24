/**
 * `sql` in one spelling, for a test that picks statements by their text:
 * Drizzle's builder writes lower-case keywords, quotes every name and
 * qualifies a column by its table, where a `sql` template is sent as written.
 */
export const plainSql = (sql: string): string =>
  sql
    .replace(/"\w+"\."(\w+)"/g, "$1")
    .replace(/"(\w+)"/g, "$1")
    .replace(
      /\b(?:select|distinct|from|where|and|or|not|in|is|null|as|join|inner|left|on|order by|group by|having|limit|offset|asc|desc|insert into|values|update|set|delete from|conflict|do nothing|do update|returning|exists)\b/g,
      (keyword) => keyword.toUpperCase(),
    )
    .replace(/\s+/g, " ");
