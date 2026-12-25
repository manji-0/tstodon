import { StatusAuthors } from "../../account-presentation";
import { type InstanceIdentity, Quote, type ThreadStatus } from "@tstodon/domain";
import type { Context } from "hono";
import { authenticate } from "../../auth";
import {
  jsonAuthError,
  jsonRepositoryError,
  queryLimit,
  queryMaxIdCursor,
  requireUser,
  setLinkHeader,
  setPaginationLinks,
  PageSize,
} from "../../http";
import { availableAccountDocumentsByIds, documentsInOrder } from "../../account-documents";
import { mastodonStatus, mastodonStatuses } from "../../local-status-documents";
import { listStatusFavouritedBy, listStatusRebloggedBy } from "../../status-interaction-store";
import {
  findShownStatusAnywhere,
  findStatusAnywhere,
  type FoundStatus,
  foundStatusTarget,
} from "../../found-status";
import { documentsById } from "../../documents-by-id";
import { mastodonRemoteStatuses } from "../../remote-status-documents";
import { findRemoteStatusesByIds } from "../../remote-status-store";
import { parseInstanceIdentity } from "../../runtime-config";
import { RemoteAccountId } from "../../remote-account-id";
import { findStatusById, findStatusesByIds } from "../../status-store";
import { permittedStatusIds } from "../../status-filter";
import { findQuoteByQuoting, listQuotePage, saveQuoteState } from "../../quote-store";
import { federateStampDeletion } from "../../quote-stamp-revoke";
import { findAccountById } from "../../account-store";
import { nowIso } from "../../clock";
import { announceNoteUpdate } from "../../local-status-update";
import { notifyAboutUpdate } from "../../note-booster-updates";
import { announceRemoteQuoteChange } from "../../remote-quote-announce";

const statusEngagementAccounts = async (
  c: Context<{ Bindings: Env }>,
  kind: "favourited_by" | "reblogged_by",
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const auth = await authenticate(c.req.raw, c.env);
  if (auth.isErr()) {
    return jsonAuthError(c, auth.error);
  }
  const viewerId = auth.value.kind === "Account" ? auth.value.account.id : undefined;
  const status = await findShownStatusAnywhere(c.env, c.req.param("id") ?? "", viewerId);
  if (status.isErr()) {
    return jsonRepositoryError(c, status.error.message);
  }
  if (!status.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const target = foundStatusTarget(status.value);
  const limit = queryLimit(c, PageSize.accounts);
  const engaged =
    kind === "favourited_by"
      ? await listStatusFavouritedBy(c.env.DB, target, limit, queryMaxIdCursor(c))
      : await listStatusRebloggedBy(c.env.DB, target, limit, queryMaxIdCursor(c));
  if (engaged.isErr()) {
    return jsonRepositoryError(c, engaged.error.message);
  }
  const ids = engaged.value.map((booster) =>
    booster.kind === "Local" ? booster.accountId : RemoteAccountId.encode(booster.actorUri),
  );
  const resolved = await availableAccountDocumentsByIds(c.env, identity.value, viewerId, ids);
  if (resolved.isErr()) {
    return jsonRepositoryError(c, resolved.error.message);
  }
  const documents = documentsInOrder(ids, resolved.value);
  // The documents are accounts; the engagement row ids live in the header.
  setPaginationLinks(
    c,
    engaged.value.map((booster) => booster.id),
    limit,
    { prev: "since_id" },
  );
  return c.json(documents);
};

export const getV1StatusesByIdFavouritedBy = (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/favourited_by">,
) => statusEngagementAccounts(c, "favourited_by");
export const getV1StatusesByIdRebloggedBy = (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/reblogged_by">,
) => statusEngagementAccounts(c, "reblogged_by");

/**
 * Mastodon's `QuotesController#index`: the accepted quotes of a status the
 * reader may see, newest quoting status first, for a token with a read scope
 * (an app's own included). Quotes by authors the reader blocks, mutes, or is
 * blocked by are left out before the limit; the rest go through
 * `StatusFilter` unless the reader wrote the quoted status, whom each quote
 * silently mentions. That reader also sees a suspended author's quote. The
 * `Link` cursors are quote ids, taken from the page before that filter.
 */
export const getV1StatusesByIdQuotes = async (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/quotes">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const auth = await authenticate(c.req.raw, c.env);
  if (auth.isErr()) {
    return jsonAuthError(c, auth.error);
  }
  const viewerId = auth.value.kind === "Account" ? auth.value.account.id : undefined;
  const status = await findShownStatusAnywhere(c.env, c.req.param("id") ?? "", viewerId);
  if (status.isErr()) {
    return jsonRepositoryError(c, status.error.message);
  }
  if (!status.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  // Mastodon's `set_status` runs before `doorkeeper_authorize!`, so a status
  // the reader may not see answers 404 even without a token.
  if (auth.value.kind === "Anonymous") {
    return jsonAuthError(c, { kind: "MissingToken" });
  }
  const limit = queryLimit(c, PageSize.statuses);
  const page = await listQuotePage(c.env.DB, foundStatusTarget(status.value), viewerId, limit, {
    maxId: c.req.query("max_id"),
    sinceId: c.req.query("since_id"),
  });
  if (page.isErr()) {
    return jsonRepositoryError(c, page.error.message);
  }
  const idsOf = (kind: "LocalStatus" | "RemoteStatus") =>
    page.value.flatMap((entry) => (entry.quoting.kind === kind ? [entry.quoting.statusId] : []));
  const [locals, remotes] = await Promise.all([
    findStatusesByIds(c.env.DB, idsOf("LocalStatus")),
    findRemoteStatusesByIds(c.env.DB, idsOf("RemoteStatus")),
  ]);
  if (locals.isErr()) {
    return jsonRepositoryError(c, locals.error.message);
  }
  if (remotes.isErr()) {
    return jsonRepositoryError(c, remotes.error.message);
  }
  const quoting = [
    ...[...locals.value.values()].map((local): ThreadStatus => ({ kind: "Local", status: local })),
    ...[...remotes.value.values()].map((remote): ThreadStatus => ({
      kind: "Remote",
      status: remote,
    })),
  ];
  const wroteQuoted =
    status.value.kind === "LocalStatus" && status.value.status.accountId === viewerId;
  const permitted = wroteQuoted ? undefined : await permittedStatusIds(c.env.DB, quoting, viewerId);
  const kept = quoting.filter((node) => permitted === undefined || permitted.has(node.status.id));
  // Mastodon renders a suspended author's quote, which `StatusFilter` drops
  // for everyone else.
  const authors = wroteQuoted ? StatusAuthors.existing : StatusAuthors.available;
  const [localDocuments, remoteDocuments] = await Promise.all([
    mastodonStatuses(
      c.env,
      identity.value,
      kept.flatMap((node) => (node.kind === "Local" ? [node.status] : [])),
      viewerId,
      authors,
    ),
    mastodonRemoteStatuses(
      c.env,
      identity.value,
      kept.flatMap((node) => (node.kind === "Remote" ? [node.status] : [])),
      viewerId,
      authors,
    ),
  ]);
  if (localDocuments.isErr()) {
    return jsonRepositoryError(c, localDocuments.error.message);
  }
  if (remoteDocuments.isErr()) {
    return jsonRepositoryError(c, remoteDocuments.error.message);
  }
  const documents = documentsInOrder(
    page.value.map((entry) => entry.quoting.statusId),
    documentsById([...localDocuments.value, ...remoteDocuments.value]),
  );
  setLinkHeader(c, {
    next: page.value.length === limit ? page.value.at(-1)?.quoteId : undefined,
    prev: documents.length > 0 ? page.value[0]?.quoteId : undefined,
    prevCursor: "since_id",
  });
  return c.json(documents);
};

/**
 * Tell local streams the quoting status changed, and the local accounts that
 * boosted or quoted it, local or remote, as Mastodon's `RevokeQuoteService`
 * runs `DistributionWorker` with `update: true` (`notify_about_update!`).
 * The stamp `Delete` is what reaches other servers.
 */
const publishQuoteRevoke = async (
  env: Env,
  identity: InstanceIdentity,
  quoting: FoundStatus,
): Promise<void> => {
  const now = nowIso();
  if (quoting.kind === "LocalStatus") {
    if (quoting.status.kind !== "LocalNote") {
      return;
    }
    const author = await findAccountById(env.DB, quoting.status.accountId);
    if (author.isErr() || !author.value) {
      return;
    }
    const announced = await announceNoteUpdate(
      env,
      identity,
      author.value,
      quoting.status,
      now,
      false,
      // A revoked quote is no edit of the note quoting it.
      "Unedited",
    );
    const notified = await notifyAboutUpdate(env, {
      kind: "LocalStatus",
      statusId: quoting.status.id,
      accountId: quoting.status.accountId,
      since: now,
    });
    if (announced.isErr() || notified.isErr()) {
      console.error(
        JSON.stringify({ kind: "QuoteRevokeNotAnnounced", statusId: quoting.status.id }),
      );
    }
    return;
  }
  await announceRemoteQuoteChange(env, quoting.status);
  const notified = await notifyAboutUpdate(env, {
    kind: "RemoteStatus",
    statusId: quoting.status.id,
    actorUri: quoting.status.actorUri,
    since: now,
  });
  if (notified.isErr()) {
    console.error(JSON.stringify({ kind: "QuoteRevokeNotAnnounced", statusId: quoting.status.id }));
  }
};

/** The quoted author withdraws a quote; the quoting status stays, unattached. */
export const postV1StatusesByIdQuotesByQuotingStatusIdRevoke = async (
  c: Context<{ Bindings: Env }, "/api/v1/statuses/:id/quotes/:quoting_status_id/revoke">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const quoted = await findStatusById(c.env.DB, c.req.param("id") ?? "");
  if (quoted.isErr()) {
    return jsonRepositoryError(c, quoted.error.message);
  }
  if (!quoted.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  if (quoted.value.accountId !== user.value.id) {
    return c.json({ error: "This action is not allowed", kind: "Forbidden" }, 403);
  }
  const quoting = await findStatusAnywhere(c.env.DB, c.req.param("quoting_status_id") ?? "");
  if (quoting.isErr()) {
    return jsonRepositoryError(c, quoting.error.message);
  }
  if (!quoting.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const quote = await findQuoteByQuoting(c.env.DB, foundStatusTarget(quoting.value));
  if (quote.isErr()) {
    return jsonRepositoryError(c, quote.error.message);
  }
  const quotesThis =
    quote.value?.quoted.kind === "LocalStatus" && quote.value.quoted.statusId === quoted.value.id;
  const revoked = quote.value && quotesThis ? Quote.revoke(quote.value) : undefined;
  if (!revoked || revoked.isErr()) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const saved = await saveQuoteState(c.env.DB, revoked.value);
  if (saved.isErr()) {
    return jsonRepositoryError(c, saved.error.message);
  }
  await federateStampDeletion(
    c.env,
    identity.value,
    user.value,
    quoted.value,
    quoting.value,
    revoked.value.id,
  );
  await publishQuoteRevoke(c.env, identity.value, quoting.value);
  // As Mastodon, the quoting status answers whoever wrote it, a suspended author stripped.
  const document =
    quoting.value.kind === "LocalStatus"
      ? await mastodonStatus(
          c.env,
          identity.value,
          quoting.value.status,
          user.value.id,
          StatusAuthors.existing,
        )
      : (
          await mastodonRemoteStatuses(
            c.env,
            identity.value,
            [quoting.value.status],
            user.value.id,
            StatusAuthors.existing,
          )
        ).map((documents) => documents[0]);
  if (document.isErr()) {
    return jsonRepositoryError(c, document.error.message);
  }
  return document.value
    ? c.json(document.value)
    : c.json({ error: "Record not found", kind: "NotFound" }, 404);
};

/** Renders a local or remote status the viewer may see, or `null` when it is hidden or gone. */
