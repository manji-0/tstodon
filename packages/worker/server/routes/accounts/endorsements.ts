import { requestViewerId } from "../../auth";
import { AccountPresentation, InstanceIdentity } from "@tstodon/domain";
import type { Context } from "hono";
import { ApiSetAccountNoteParamsSchema } from "@tstodon/api";
import { findAccountByIdOrUsername } from "../../account-store";
import {
  jsonAuthError,
  jsonRepositoryError,
  jsonValidationError,
  queryLimit,
  queryMaxIdCursor,
  queryUnlimited,
  requireUser,
  setPaginationLinks,
  PageSize,
} from "../../http";
import { availableAccountDocumentsByIds, documentsInOrder } from "../../account-documents";
import { accountRefPresentation } from "../../account-presentation";
import { localRef } from "../../account-ref";
import { mastodonRelationship } from "../../relationship-document";
import { RemoteAccountId } from "../../remote-account-id";
import { parseInstanceIdentity } from "../../runtime-config";
import { endorseAccount, listEndorsements, unendorseAccount } from "../../endorsement-store";
import { relationshipFlags, setAccountNote } from "../../relationship-store";
import { readParams } from "../../request-params";

export const relationshipTarget = async (
  c: Context<{ Bindings: Env }>,
  identity: InstanceIdentity,
  targetId: string,
): Promise<Readonly<{ accountId: string | null; actorUri: string }> | undefined> => {
  const local = await findAccountByIdOrUsername(c.env.DB, targetId);
  if (local.isOk() && local.value) {
    return {
      accountId: local.value.id,
      actorUri: InstanceIdentity.actorUrl(identity, local.value.username),
    };
  }
  const actorUri = RemoteAccountId.decode(targetId);
  if (actorUri.isOk()) {
    return { accountId: null, actorUri: actorUri.value };
  }
  return undefined;
};

const setEndorsed = async (c: Context<{ Bindings: Env }>, endorse: boolean): Promise<Response> => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const targetId = c.req.param("id") ?? "";
  const target = await relationshipTarget(c, identity.value, targetId);
  if (!target) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const changed = endorse
    ? await endorseAccount(c.env.DB, user.value.id, target)
    : await unendorseAccount(c.env.DB, user.value.id, target.accountId ?? target.actorUri);
  if (changed.isErr()) {
    return jsonRepositoryError(c, changed.error.message);
  }
  const flags = await relationshipFlags(c.env.DB, user.value.id, targetId);
  if (flags.isErr()) {
    return jsonRepositoryError(c, flags.error.message);
  }
  return c.json(mastodonRelationship(targetId, flags.value));
};

export const postV1AccountsByIdEndorse = (
  c: Context<{ Bindings: Env }, "/api/v1/accounts/:id/endorse">,
) => setEndorsed(c, true);
export const postV1AccountsByIdUnendorse = (
  c: Context<{ Bindings: Env }, "/api/v1/accounts/:id/unendorse">,
) => setEndorsed(c, false);

export const postV1AccountsByIdNote = async (
  c: Context<{ Bindings: Env }, "/api/v1/accounts/:id/note">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  const targetId = c.req.param("id") ?? "";
  const target = await relationshipTarget(c, identity.value, targetId);
  if (!target) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const body = await readParams(c, ApiSetAccountNoteParamsSchema);
  if (body.isErr()) {
    return jsonValidationError(c);
  }
  const saved = await setAccountNote(
    c.env.DB,
    user.value.id,
    { ...target, id: targetId },
    body.value.comment,
  );
  if (saved.isErr()) {
    return jsonRepositoryError(c, saved.error.message);
  }
  const flags = await relationshipFlags(c.env.DB, user.value.id, targetId);
  if (flags.isErr()) {
    return jsonRepositoryError(c, flags.error.message);
  }
  return c.json(mastodonRelationship(targetId, flags.value));
};

const endorsementDocuments = async (
  c: Context<{ Bindings: Env }>,
  identity: InstanceIdentity,
  ownerId: string,
  options: Readonly<{ unlimited: boolean }> = { unlimited: false },
): Promise<Response> => {
  const limit = queryLimit(c, PageSize.accounts);
  const rows = await listEndorsements(
    c.env.DB,
    ownerId,
    options.unlimited ? { kind: "All" } : { kind: "Page", limit, cursor: queryMaxIdCursor(c) },
  );
  if (rows.isErr()) {
    return jsonRepositoryError(c, rows.error.message);
  }
  const ids = rows.value.map((row) => row.accountId ?? RemoteAccountId.encode(row.actorUri));
  const resolved = await availableAccountDocumentsByIds(
    c.env,
    identity,
    await requestViewerId(c.req.raw, c.env),
    ids,
  );
  if (resolved.isErr()) {
    return jsonRepositoryError(c, resolved.error.message);
  }
  const documents = documentsInOrder(ids, resolved.value);
  if (options.unlimited) {
    return c.json(documents);
  }
  setPaginationLinks(
    c,
    rows.value.map((row) => row.id),
    limit,
    { prev: "since_id" },
  );
  return c.json(documents);
};

export const getV1Endorsements = async (c: Context<{ Bindings: Env }, "/api/v1/endorsements">) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const user = await requireUser(c);
  if (user.isErr()) {
    return jsonAuthError(c, user.error);
  }
  // `Api::V1::EndorsementsController#unlimited?`: exactly "0" asks for every endorsement.
  return endorsementDocuments(c, identity.value, user.value.id, {
    unlimited: queryUnlimited(c),
  });
};

export const getV1AccountsByIdEndorsements = async (
  c: Context<{ Bindings: Env }, "/api/v1/accounts/:id/endorsements">,
) => {
  const identity = parseInstanceIdentity(c.env);
  if (identity.isErr()) {
    return c.json(identity.error, 500);
  }
  const account = await findAccountByIdOrUsername(c.env.DB, c.req.param("id") ?? "");
  if (account.isErr()) {
    return jsonRepositoryError(c, account.error.message);
  }
  if (!account.value) {
    return c.json({ error: "Record not found", kind: "NotFound" }, 404);
  }
  const presentation = await accountRefPresentation(c.env, localRef(identity.value, account.value));
  if (presentation.isErr()) {
    return jsonRepositoryError(c, presentation.error.message);
  }
  if (!AccountPresentation.available(presentation.value)) {
    return c.json([]);
  }
  return endorsementDocuments(c, identity.value, account.value.id);
};
