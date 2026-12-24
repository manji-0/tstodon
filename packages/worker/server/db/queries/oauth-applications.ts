import { eq, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const ensureWebApplication = (
  id: string,
  scopes: string,
  createdAt: string,
) => sql`INSERT OR IGNORE INTO ${t.oauthApplications} (id, client_id, client_secret_hash, name, website, redirect_uris, scopes, created_at)
VALUES (${id}, ${id}, '', 'Web', NULL, 'urn:ietf:wg:oauth:2.0:oob', ${scopes}, ${createdAt})`;

export const findOauthApplicationByClientId = (clientId: string) =>
  qb
    .select({
      id: t.oauthApplications.id,
      client_id: t.oauthApplications.clientId,
      client_secret_hash: t.oauthApplications.clientSecretHash,
      name: t.oauthApplications.name,
      website: t.oauthApplications.website,
      redirect_uris: t.oauthApplications.redirectUris,
      scopes: t.oauthApplications.scopes,
      created_at: t.oauthApplications.createdAt,
    })
    .from(t.oauthApplications)
    .where(eq(t.oauthApplications.clientId, clientId));

export const findOauthApplicationById = (id: string) =>
  qb
    .select({
      id: t.oauthApplications.id,
      client_id: t.oauthApplications.clientId,
      client_secret_hash: t.oauthApplications.clientSecretHash,
      name: t.oauthApplications.name,
      website: t.oauthApplications.website,
      redirect_uris: t.oauthApplications.redirectUris,
      scopes: t.oauthApplications.scopes,
      created_at: t.oauthApplications.createdAt,
    })
    .from(t.oauthApplications)
    .where(eq(t.oauthApplications.id, id));

export const insertOauthApplication = (
  id: string,
  clientId: string,
  clientSecretHash: string,
  name: string,
  website: string,
  redirectUris: string,
  scopes: string,
  createdAt: string,
) =>
  qb.insert(t.oauthApplications).values({
    id: id,
    clientId: clientId,
    clientSecretHash: clientSecretHash,
    name: name,
    website: sql`NULLIF(${website}, '')`,
    redirectUris: redirectUris,
    scopes: scopes,
    createdAt: createdAt,
  });
