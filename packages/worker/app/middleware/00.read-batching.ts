import type { Context, Next } from "hono";
import { readBatching } from "#server/read-batching";

// Every request's concurrent D1 reads go out as one batch.
export default (c: Context<{ Bindings: Env }, string>, next: Next) => {
  c.env = readBatching(c.env);
  return next();
};
