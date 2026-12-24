import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import {
  FediRole,
  type FediRole as FediRoleValue,
  type LocalAccount,
  LocalAccountModeration,
} from "@tstodon/domain";
import { LocalAccountModerationColumns } from "./account-moderation-store";
import { recordAccountActivity } from "./account-activity";
import { accountFromRow, AccountRowSchema } from "./account-store";
import { parseRow, runD1, type RepositoryError } from "./d1";
import { findAccessTokenAccount } from "./db/queries/oauth-access-tokens";
import { requiredScope, scopeAllows } from "./oauth-scope";
import { sha256Hex } from "./oauth-store";
import { queryTyped } from "./typed-sql";

export type AuthError =
  | Readonly<{ kind: "MissingToken" }>
  | Readonly<{ kind: "InvalidToken" }>
  | Readonly<{ kind: "VerificationUnavailable" }>
  | Readonly<{ kind: "Forbidden" }>
  | Readonly<{ kind: "InsufficientScope" }>
  | RepositoryError;

/** The OAuth access token a request presented. */
export type AccessToken = Readonly<{
  id: string;
  applicationId: string;
  scopes: ReadonlyArray<string>;
}>;

export type AuthContext =
  | Readonly<{ kind: "Anonymous" }>
  /** A client_credentials token: the app, acting for no one. */
  | Readonly<{ kind: "Application"; token: AccessToken }>
  | (Readonly<{ kind: "Account" }> & AuthenticatedSession);

export type AuthenticatedSession = Readonly<{
  account: LocalAccount;
  role: FediRoleValue;
  token: AccessToken;
  /** Whether the account moved away, which bars it from acting (`requireFunctionalUser`). */
  moved: boolean;
}>;

export const bearerToken = (request: Request): string | undefined => {
  const header = request.headers.get("Authorization");
  if (header && header.toLowerCase().startsWith("bearer ")) {
    const token = header.slice("bearer ".length).trim();
    return token.length > 0 ? token : undefined;
  }
  // A browser WebSocket cannot set headers, so streaming clients pass the
  // token as `access_token` or as the WebSocket subprotocol, both of which
  // Mastodon's streaming server accepts.
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/v1/streaming")) {
    const token =
      url.searchParams.get("access_token")?.trim() ||
      request.headers.get("Sec-WebSocket-Protocol")?.trim();
    return token && token.length > 0 ? token : undefined;
  }
  return undefined;
};

const TokenRowSchema = z.object({
  token_id: z.string(),
  application_id: z.string(),
  scopes: z.string(),
  account_id: z.string().nullable(),
  auth_role: z.string().nullable(),
  web_session_id: z.string().nullable(),
  web_session_expires_at: z.number().nullable(),
  moved_account_id: z.string().nullable(),
});

/**
 * The token row keeps the account's columns, which `AccountRowSchema` and
 * `LocalAccountModerationColumns` read when it has one.
 */
const TokenQueryRowSchema = TokenRowSchema.loose();

/** Better Auth's admin plugin stores roles comma-separated. */
export const roleFromAuthUser = (role: unknown): FediRoleValue =>
  (typeof role === "string" ? role : "")
    .split(",")
    .map((name) => name.trim())
    .includes("admin")
    ? FediRole.Admin
    : FediRole.User;

/**
 * Each request's authentication, so the rate-limit middleware and the route
 * handler after it (which both ask) read the token once.
 */
const authentications = new WeakMap<
  Request,
  Readonly<{ env: Env; result: Promise<Result<AuthContext, AuthError>> }>
>();

/**
 * The account a request is made as, none when it is anonymous or its token
 * is refused: whom a rendered account's `feature_approval.current_user` is
 * for. The route has answered a refused token already.
 */
export const requestViewerId = async (request: Request, env: Env): Promise<string | undefined> => {
  const auth = await authenticate(request, env);
  return auth.isOk() && auth.value.kind === "Account" ? auth.value.account.id : undefined;
};

/**
 * Who a request acts as, from its `Authorization: Bearer` OAuth token. The
 * token must carry a scope for the request's method and path; suspended and
 * disabled accounts are refused. A request is looked up once.
 */
export const authenticate = (
  request: Request,
  env: Env,
): Promise<Result<AuthContext, AuthError>> => {
  const known = authentications.get(request);
  if (known !== undefined && known.env === env) {
    return known.result;
  }
  const result = lookUpToken(request, env);
  authentications.set(request, { env, result });
  return result;
};

/**
 * Carry `from`'s authentication over to `to`, the same request with its body
 * wrapped: middleware that replaces the request would otherwise have the
 * route look the token up again.
 */
export const keepAuthentication = (from: Request, to: Request): void => {
  const known = authentications.get(from);
  if (known !== undefined) {
    authentications.set(to, known);
  }
};

const lookUpToken = async (request: Request, env: Env): Promise<Result<AuthContext, AuthError>> => {
  const presented = bearerToken(request);
  if (!presented) {
    return ok({ kind: "Anonymous" });
  }
  const rows = await runD1(async () =>
    queryTyped(env.DB, findAccessTokenAccount(await sha256Hex(presented)), TokenQueryRowSchema),
  );
  if (rows.isErr()) {
    return err(rows.error);
  }
  const row = rows.value[0];
  if (row === undefined) {
    return err({ kind: "InvalidToken" });
  }
  if (row.web_session_id !== null && (row.web_session_expires_at ?? 0) <= Date.now()) {
    // The web app's token lives only as long as its Better Auth session.
    return err({ kind: "InvalidToken" });
  }
  const token: AccessToken = {
    id: row.token_id,
    applicationId: row.application_id,
    scopes: row.scopes.split(" ").filter((scope) => scope.length > 0),
  };
  const path = new URL(request.url).pathname;
  if (!scopeAllows(token.scopes, requiredScope(request.method, path), path)) {
    return err({ kind: "InsufficientScope" });
  }
  if (row.account_id === null) {
    return ok({ kind: "Application", token });
  }
  const accountRow = parseRow(AccountRowSchema, row).andThen(accountFromRow);
  if (accountRow.isErr()) {
    return err(accountRow.error);
  }
  const moderation = parseRow(LocalAccountModerationColumns, row);
  if (moderation.isErr()) {
    return err(moderation.error);
  }
  if (LocalAccountModeration.isBarred(moderation.value)) {
    // Mastodon's `disable` action blocks the login while the profile stays.
    return err({ kind: "Forbidden" });
  }
  await recordAccountActivity(env.DB, accountRow.value.id, request);
  return ok({
    kind: "Account",
    account: accountRow.value,
    role: roleFromAuthUser(row.auth_role),
    token,
    moved: row.moved_account_id !== null,
  });
};

export const requireSession = async (
  request: Request,
  env: Env,
): Promise<Result<AuthenticatedSession, AuthError>> => {
  const auth = await authenticate(request, env);
  if (auth.isErr()) {
    return err(auth.error);
  }
  if (auth.value.kind !== "Account") {
    // An app-only token, like no token, has no user to act for.
    return err({ kind: "MissingToken" });
  }
  const { account, role, token, moved } = auth.value;
  return ok({ account, role, token, moved });
};

export const requireAccount = async (
  request: Request,
  env: Env,
): Promise<Result<LocalAccount, AuthError>> => {
  const session = await requireSession(request, env);
  if (session.isErr()) {
    return err(session.error);
  }
  return ok(session.value.account);
};

export const requireAdmin = async (
  request: Request,
  env: Env,
): Promise<Result<AuthenticatedSession, AuthError>> => {
  const session = await requireSession(request, env);
  if (session.isErr()) {
    return err(session.error);
  }
  if (!FediRole.isAdmin(session.value.role)) {
    return err({ kind: "Forbidden" });
  }
  return ok(session.value);
};
