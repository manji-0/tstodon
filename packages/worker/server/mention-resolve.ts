import { CoveredHosts, Hostname, InstanceIdentity, RemoteActor } from "@tstodon/domain";
import type { LocalAccount } from "@tstodon/domain";
import { err, ok, type Result } from "neverthrow";
import { findAccountsByIds, findAccountsByUsernames } from "./account-store";
import type { RepositoryError } from "./d1";
import type { NoteMention } from "./activitypub";
import { listStatusMentions } from "./mention-store";
import { suspendedDomains } from "./admin-domain-block-store";
import { mentionUsernames, remoteMentionHandles, type PostMention } from "./html";
import { resolveRemoteActorByHandle } from "./remote-actor-fetch";
import { queueRemoteActorPurge } from "./remote-actor-purge";
import { findRemoteActorsByHandles, findRemoteActorsByUris } from "./remote-actor-store";
import { allowListAdmits, federationAllowHosts } from "./runtime-config";
import { instanceActorFetchSigner } from "./instance-actor";
import { RemoteAccountId } from "./remote-account-id";

const MAX_MENTION_LOOKUPS = 20;

/**
 * Remote actors a post's `@user@domain` handles name, as
 * `resolveRemoteActorByHandle` finds them: the cached actor while its
 * confirmation is under a day old, otherwise re-confirmed or resolved over
 * WebFinger. A handle on a suspended or non-federating domain, an actor
 * whose account domain or URI host is one, or a handle that does not resolve,
 * is left out and the post goes ahead, as in Mastodon. Unlike Mastodon, at
 * most `MAX_MENTION_LOOKUPS` handles go to the network per post; one lookup
 * can chain several WebFinger and actor fetches, so a post naming many
 * uncached handles would otherwise run for minutes. Handles past the cap
 * resolve from the cache only.
 */
type RemoteMention = Readonly<{
  written: Readonly<{ username: string; domain: string }>;
  actor: RemoteActor;
}>;

const resolveRemoteMentions = async (
  env: Env,
  identity: InstanceIdentity,
  text: string,
): Promise<ReadonlyArray<RemoteMention>> => {
  const handles = remoteMentionHandles(text, identity.domain);
  if (handles.length === 0) {
    return [];
  }
  const blockedHosts = await suspendedDomains(env.DB);
  const allowHosts = await federationAllowHosts(env);
  const fetchSigner = instanceActorFetchSigner(env.DB, identity);
  const queueActorPurge = queueRemoteActorPurge(env);
  let lookUpsLeft = MAX_MENTION_LOOKUPS;
  const mayLookUp = (): boolean => {
    if (lookUpsLeft === 0) {
      return false;
    }
    lookUpsLeft -= 1;
    return true;
  };
  const mentions: RemoteMention[] = [];
  for (const handle of handles) {
    if (CoveredHosts.covers(blockedHosts, Hostname.ofAuthority(handle.domain))) {
      continue;
    }
    const resolved = await resolveRemoteActorByHandle(
      env.DB,
      identity,
      `${handle.username}@${handle.domain}`,
      { allowHosts, blockedHosts, mayLookUp, fetchSigner, queueActorPurge },
    );
    const admitted =
      resolved.isOk() &&
      RemoteActor.hostnames(resolved.value).every(
        (host) => !CoveredHosts.covers(blockedHosts, host) && allowListAdmits(allowHosts, host),
      );
    if (resolved.isOk() && admitted) {
      mentions.push({ written: handle, actor: resolved.value });
    }
  }
  return mentions;
};

/**
 * The accounts post text mentions that exist: local accounts, and remote
 * actors that resolve. `remoteHandles` keeps the handle each remote was
 * written as, which may name another domain than the actor's canonical one
 * (a split-domain server), so the formatter can link it as written.
 */
export type ResolvedMentions = Readonly<{
  locals: ReadonlyArray<LocalAccount>;
  remotes: ReadonlyArray<RemoteActor>;
  remoteHandles: ReadonlyArray<RemoteMention>;
}>;

/** The local accounts post text mentions. */
export const findMentionedLocals = (
  db: D1Database,
  identity: InstanceIdentity,
  text: string,
): Promise<Result<ReadonlyArray<LocalAccount>, RepositoryError>> =>
  findAccountsByUsernames(db, [...mentionUsernames(text, identity.domain)]);

export const resolveMentions = async (
  env: Env,
  identity: InstanceIdentity,
  text: string,
  /** {@link findMentionedLocals} of `text`, when the caller already read them. */
  localsRead?: Result<ReadonlyArray<LocalAccount>, RepositoryError>,
): Promise<Result<ResolvedMentions, RepositoryError>> => {
  const locals = localsRead ?? (await findMentionedLocals(env.DB, identity, text));
  if (locals.isErr()) {
    return err(locals.error);
  }
  const remoteHandles = await resolveRemoteMentions(env, identity, text);
  const remotes = new Map(remoteHandles.map(({ actor }) => [actor.actorUri, actor]));
  return ok({ locals: locals.value, remotes: [...remotes.values()], remoteHandles });
};

/**
 * What `formatPostText` links each resolved mention to: the REST
 * `mentions[].url`, the account's profile page (Mastodon's `url_for`). The
 * `Mention` tags name the actor instead ({@link loadNoteMentions}).
 */
export const mentionLinks = (
  identity: InstanceIdentity,
  resolved: ResolvedMentions,
): ReadonlyArray<PostMention> => [
  ...resolved.locals.map((account) => ({
    username: account.username,
    domain: null,
    url: InstanceIdentity.profileUrl(identity, account.username),
  })),
  ...resolved.remoteHandles.map(({ written, actor }) => ({
    username: written.username,
    domain: written.domain,
    url: RemoteActor.profileUrl(actor),
  })),
];

/**
 * An account this server has, as a written mention finds it: what the
 * formatters link it to, and its REST `Mention` id and `acct`.
 */
export type KnownMention = PostMention & Readonly<{ id: string; acct: string }>;

/**
 * The accounts the mentions in `values` name that this server has: the local
 * accounts, and the remote actors cached under the handle as written, as
 * Mastodon's `EntityCache#mention` finds an account for a profile field or an
 * announcement. Nothing is fetched, and a failed read links none.
 */
export const knownMentions = async (
  db: D1Database,
  identity: InstanceIdentity,
  values: ReadonlyArray<string>,
): Promise<ReadonlyArray<KnownMention>> => {
  const [locals, remotes] = await Promise.all([
    findAccountsByUsernames(
      db,
      values.flatMap((value) => mentionUsernames(value, identity.domain)),
    ),
    findRemoteActorsByHandles(
      db,
      values.flatMap((value) => remoteMentionHandles(value, identity.domain)),
    ),
  ]);
  return [
    ...(locals.isOk() ? locals.value : []).map((account) => ({
      id: account.id,
      username: account.username,
      domain: null,
      acct: account.username,
      url: InstanceIdentity.profileUrl(identity, account.username),
    })),
    ...(remotes.isOk() ? remotes.value : []).map((actor) => ({
      id: RemoteAccountId.encode(actor.actorUri),
      username: actor.username,
      domain: actor.domain,
      acct: `${actor.username}@${actor.domain}`,
      url: RemoteActor.profileUrl(actor),
    })),
  ];
};

/** The `Mention` tags of a local note, from its stored local and remote mentions. */
export const loadNoteMentions = async (
  db: D1Database,
  identity: InstanceIdentity,
  statusId: string,
): Promise<ReadonlyArray<NoteMention>> => {
  const mentions = await listStatusMentions(db, [statusId]);
  const entry = mentions.isOk() ? mentions.value.get(statusId) : undefined;
  if (!entry) {
    return [];
  }
  const [accounts, actors] = await Promise.all([
    findAccountsByIds(db, entry.accountIds),
    findRemoteActorsByUris(db, entry.actorUris),
  ]);
  return [
    ...(accounts.isOk() ? [...accounts.value.values()] : []).map((account) => ({
      href: InstanceIdentity.actorUrl(identity, account.username),
      name: `@${account.username}@${identity.domain}`,
    })),
    ...(actors.isOk() ? [...actors.value.values()] : []).map((actor) => ({
      href: actor.actorUri,
      name: `@${actor.username}@${actor.domain}`,
    })),
  ];
};

/**
 * {@link loadNoteMentions} for several notes, keyed by note id, in four
 * statements. The accounts and actors of all the notes are read at once;
 * each note lists its own in the order the read gives them, as its own read
 * would.
 */
export const loadNotesMentions = async (
  db: D1Database,
  identity: InstanceIdentity,
  statusIds: ReadonlyArray<string>,
): Promise<ReadonlyMap<string, ReadonlyArray<NoteMention>>> => {
  const mentions = await listStatusMentions(db, statusIds);
  if (mentions.isErr()) {
    return new Map();
  }
  const entries = [...mentions.value.values()];
  const [accounts, actors] = await Promise.all([
    findAccountsByIds(
      db,
      entries.flatMap((entry) => entry.accountIds),
    ),
    findRemoteActorsByUris(
      db,
      entries.flatMap((entry) => entry.actorUris),
    ),
  ]);
  return new Map(
    [...mentions.value].map(([statusId, entry]) => {
      const accountIds = new Set(entry.accountIds);
      const actorUris = new Set(entry.actorUris);
      return [
        statusId,
        [
          ...(accounts.isOk() ? [...accounts.value.values()] : [])
            .filter((account) => accountIds.has(account.id))
            .map((account) => ({
              href: InstanceIdentity.actorUrl(identity, account.username),
              name: `@${account.username}@${identity.domain}`,
            })),
          ...(actors.isOk() ? [...actors.value.values()] : [])
            .filter((actor) => actorUris.has(actor.actorUri))
            .map((actor) => ({
              href: actor.actorUri,
              name: `@${actor.username}@${actor.domain}`,
            })),
        ],
      ];
    }),
  );
};
