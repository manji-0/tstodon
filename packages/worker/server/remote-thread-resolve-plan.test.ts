import { describe, expect, it } from "vite-plus/test";
import { queryPlan } from "../test/query-plan";
import { findRemoteThreadResolveExhausted } from "./db/queries/remote-statuses";

describe("the exhausted thread chain lookup's plan", () => {
  it("seeks the reply by its object URI", async () => {
    expect(
      await queryPlan(
        findRemoteThreadResolveExhausted(
          "https://remote.example/notes/1",
          "9999-12-31T23:59:59.999Z",
        ),
      ),
    ).toEqual([
      expect.stringMatching(/^SEARCH remote_statuses USING INDEX \S+ \(object_uri=\?\)$/),
    ]);
  });
});
