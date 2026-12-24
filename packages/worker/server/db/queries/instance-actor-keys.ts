import { eq, sql } from "drizzle-orm";
import { literal, qb, statement } from "../builder";
import * as t from "../schema";

export const findInstanceActorKeyDates = statement<[]>(() =>
  qb
    .select({
      created_at: t.instanceActorKeys.createdAt,
      rotated_at: t.instanceActorKeys.rotatedAt,
    })
    .from(t.instanceActorKeys)
    .where(eq(t.instanceActorKeys.id, literal(1))),
);

export const findInstanceActorKeys = statement<[]>(() =>
  qb
    .select({
      public_key_pem: t.instanceActorKeys.publicKeyPem,
      private_key_jwk: t.instanceActorKeys.privateKeyJwk,
    })
    .from(t.instanceActorKeys)
    .where(eq(t.instanceActorKeys.id, literal(1))),
);

/**
 * The first key pair stored wins; a concurrent first use keeps it.
 */
export const insertInstanceActorKeys = statement<
  [publicKeyPem: string, privateKeyJwk: string, createdAt: string]
>((publicKeyPem, privateKeyJwk, createdAt) =>
  qb
    .insert(t.instanceActorKeys)
    .values({
      id: 1,
      publicKeyPem: publicKeyPem,
      privateKeyJwk: privateKeyJwk,
      createdAt: createdAt,
    })
    .onConflictDoNothing({ target: t.instanceActorKeys.id }),
);

/**
 * Replace the instance actor's key pair, or store the first one.
 */
export const rotateInstanceActorKeys = statement<
  [publicKeyPem: string, privateKeyJwk: string, rotatedAt: string]
>((publicKeyPem, privateKeyJwk, rotatedAt) =>
  qb
    .insert(t.instanceActorKeys)
    .values({
      id: 1,
      publicKeyPem: publicKeyPem,
      privateKeyJwk: privateKeyJwk,
      createdAt: rotatedAt,
      rotatedAt: rotatedAt,
    })
    .onConflictDoUpdate({
      target: t.instanceActorKeys.id,
      set: {
        publicKeyPem: sql`excluded.public_key_pem`,
        privateKeyJwk: sql`excluded.private_key_jwk`,
        rotatedAt: sql`excluded.rotated_at`,
      },
    }),
);
