import { extractHashtags } from "@tstodon/core";
import { tagUrl } from "./tag-documents";
import type {
  ApiAccountJSON,
  ApiCollectionJSON,
  ApiMediaAttachmentJSON,
  ApiOriginalStatusJSON,
  ApiPreviewCardJSON,
  ApiQuotedStatusJSON,
  ApiShallowQuoteJSON,
  ApiStatusJSON,
} from "@tstodon/api";
import {
  InstanceIdentity,
  type LocalAccount,
  type LocalNote,
  LocalStatus,
  QuoteInteractionPolicy,
  type QuoteValue,
  type RemoteStatus,
  StatusTarget,
  type StatusTargetValue,
  Visibility,
} from "@tstodon/domain";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import {
  type PresentedAccount,
  presentedAccounts,
  startLocalAccountReads,
} from "./account-documents";
import { boostedStatusAuthors, StatusAuthors } from "./account-presentation";
import { findAccountsByIds } from "./account-store";
import type { FoundStatus } from "./found-status";
import { findPollsByStatusIds, type PollRecord } from "./poll-store";
import { findQuotesByQuoting, findStatusQuotePolicies, type QuotePolicy } from "./quote-store";
import { mentionEntities } from "./mention-documents";
import { findMentionedAccounts, listStatusMentions } from "./mention-store";
import { inReplyToAccountId } from "./remote-account-id";
import { findRemoteActorsByUris } from "./remote-actor-store";
import { mastodonRemoteStatuses, mastodonShallowRemoteStatuses } from "./remote-status-documents";
import {
  isQuotedStatusShown,
  mastodonQuote,
  mastodonShallowQuote,
  type QuotedDocument,
} from "./quote-document";
import { quotedStatusAccess } from "./quoted-status-access";
import { findRemoteStatusesByIds, findRemoteStatusRefsByObjectUris } from "./remote-status-store";
import { findStatusesByIds, listStatusReplyLinks } from "./status-store";
import { listStatusCards } from "./status-card-store";
import {
  NO_STATUS_INTERACTIONS,
  type StatusInteractionCounts,
  statusInteractionCountsByIds,
} from "./status-interaction-store";
import { findMediaByIds, type MediaRow } from "./media-store";
import { type CustomEmoji, customEmojiJson, emojisInTexts, statusEmojiTexts } from "./emoji";
import { sensitizedAccountIds } from "./account-flag-store";
import { loadCustomEmojis } from "./custom-emoji-store";
import { listStatusMuteRoots, resolveThreadRootStatusIds } from "./status-mute-store";
import { cardDocument, parseCardJson } from "./link-card";
import { mastodonMedia } from "./media-document";
import { pollJson } from "./poll-document";
import { noteQuotePolicy, quoteInteractionPolicy } from "./quote-policy-name";
import { documentsById } from "./documents-by-id";
import { jsonStringArray, runD1, type RepositoryError } from "./d1";
import { listFollowedAccountIds as listFollowedAccountIdsSql } from "./db/queries/follows";
import { queryTyped } from "./typed-sql";
import { taggedCollectionDocuments } from "./tagged-collection-documents";

const TargetAccountIdRow = z.object({ target_account_id: z.string() });

/** Which of `accountIds` the viewer follows. */
const followedAccountIds = async (
  db: D1Database,
  viewerId: string,
  accountIds: ReadonlyArray<string>,
): Promise<Result<ReadonlySet<string>, RepositoryError>> => {
  const unique = [...new Set(accountIds)];
  if (unique.length === 0) {
    return ok(new Set());
  }
  return runD1(async () => {
    const rows = await queryTyped(
      db,
      listFollowedAccountIdsSql(viewerId, jsonStringArray(unique)),
      TargetAccountIdRow,
    );
    return new Set(rows.map((row) => row.target_account_id));
  });
};

const mediaAttachmentsJson = (
  identity: InstanceIdentity,
  mediaIds: ReadonlyArray<string>,
  mediaById: ReadonlyMap<string, MediaRow>,
): ApiMediaAttachmentJSON[] => {
  const media: ApiMediaAttachmentJSON[] = [];
  for (const mediaId of mediaIds) {
    const row = mediaById.get(mediaId);
    if (!row) {
      continue;
    }
    media.push(mastodonMedia(identity, row));
  }
  return media;
};

const buildLocalNoteDocument = (
  identity: InstanceIdentity,
  status: LocalNote,
  account: LocalAccount,
  accountDoc: ApiAccountJSON,
  interactions: StatusInteractionCounts,
  poll: PollRecord | undefined,
  mediaById: ReadonlyMap<string, MediaRow>,
  answeredAccountId: string | null,
  instanceEmojis: ReadonlyArray<CustomEmoji>,
  muted: boolean,
  sensitized: boolean,
  card: ApiPreviewCardJSON | null,
  taggedCollections: ApiCollectionJSON[],
): ApiOriginalStatusJSON => {
  const uri = `${InstanceIdentity.actorUrl(identity, account.username)}/statuses/${status.id}`;
  const attachments = mediaAttachmentsJson(identity, status.mediaIds, mediaById);
  return {
    id: status.id,
    created_at: status.createdAt,
    in_reply_to_id: status.inReplyToId,
    in_reply_to_account_id: answeredAccountId,
    sensitive: status.sensitive || (sensitized && attachments.length > 0),
    spoiler_text: status.spoilerText,
    visibility: Visibility.toRest(status.visibility),
    language: status.language.kind === "Present" ? status.language.value : null,
    uri,
    url: InstanceIdentity.statusUrl(identity, account.username, status.id),
    replies_count: interactions.replies,
    reblogs_count: interactions.reblogs,
    favourites_count: interactions.favourites,
    edited_at: status.editedAt,
    favourited: interactions.favourited,
    reblogged: interactions.reblogged,
    muted,
    bookmarked: interactions.bookmarked,
    content: status.contentHtml,
    reblog: null,
    account: accountDoc,
    media_attachments: attachments,
    mentions: [],
    tags: extractHashtags(status.text).map((name) => ({ name, url: tagUrl(identity, name) })),
    emojis: emojisInTexts(
      statusEmojiTexts(
        status,
        poll?.options.map((option) => option.title),
      ),
      instanceEmojis,
    ).map(customEmojiJson),
    card,
    poll: poll ? pollJson(poll, instanceEmojis) : null,
    quote: null,
    quotes_count: interactions.quotes,
    quote_approval: { automatic: [], manual: [], current_user: "denied" },
    tagged_collections: taggedCollections,
  };
};

/**
 * {@link mastodonStatuses} for one status. `held` are statuses the caller has
 * already read that it may boost or quote, which are not read again.
 */
export const mastodonStatus = async (
  env: Env,
  identity: InstanceIdentity,
  status: LocalStatus,
  viewerId: string | undefined,
  authors: StatusAuthors = StatusAuthors.available,
  held: ReadonlyArray<FoundStatus> = [],
): Promise<Result<ApiStatusJSON | undefined, RepositoryError>> =>
  (await renderLocalStatuses(env, identity, [status], viewerId, authors, held)).map(
    ({ documents }) => documents[0],
  );

/**
 * Local statuses as Mastodon statuses rendered for the viewer, in the order
 * given. A status whose author's presentation `authors` refuses is left out,
 * as is a boost whose booster it refuses; a boost wraps a suspended author's
 * status with the author stripped, and a quote of an unavailable author's
 * status, or of one the viewer may not see, is `unauthorized`, and one of an
 * author the viewer blocks or mutes is labelled so, as Mastodon's
 * `StatusFilter` renders it.
 */
export const mastodonStatuses = async (
  env: Env,
  identity: InstanceIdentity,
  statuses: ReadonlyArray<LocalStatus>,
  viewerId: string | undefined,
  authors: StatusAuthors = StatusAuthors.available,
): Promise<Result<ApiStatusJSON[], RepositoryError>> =>
  statuses.length === 0
    ? ok([])
    : (await renderLocalStatuses(env, identity, statuses, viewerId, authors)).map(
        ({ documents }) => documents,
      );

/**
 * {@link mastodonStatuses} for local statuses shown inside another's quote,
 * as Mastodon's `ShallowStatusSerializer`: each one's own quote by id only,
 * which ends the nesting. A boost is never quoted, so boosts are left out.
 */
export const mastodonShallowStatuses = async (
  env: Env,
  identity: InstanceIdentity,
  statuses: ReadonlyArray<LocalStatus>,
  viewerId: string | undefined,
): Promise<Result<ApiQuotedStatusJSON[], RepositoryError>> =>
  statuses.length === 0
    ? ok([])
    : (await renderLocalStatuses(env, identity, statuses, viewerId, StatusAuthors.available)).map(
        ({ shallow }) =>
          statuses.flatMap((status) => {
            const document = shallow(status);
            return document ? [document] : [];
          }),
      );

/** What `statuses` render from, all read by their own, author and media ids: one D1 round. */
const readStatusParts = async (
  env: Env,
  identity: InstanceIdentity,
  statuses: ReadonlyArray<LocalStatus>,
  viewerId: string | undefined,
) => {
  const accountIds = [...new Set(statuses.map((status) => status.accountId))];
  const notes = statuses.filter(LocalStatus.isNote);
  const noteIds = notes.map((note) => note.id);
  const [
    accounts,
    interactions,
    polls,
    media,
    sensitized,
    cards,
    policies,
    following,
    replyLinks,
    mentions,
    mentionedAccounts,
    taggedCollectionsOf,
  ] = await Promise.all([
    findAccountsByIds(env.DB, accountIds),
    statusInteractionCountsByIds(env.DB, noteIds, viewerId),
    findPollsByStatusIds(env.DB, noteIds, viewerId),
    findMediaByIds(env.DB, [...new Set(notes.flatMap((note) => note.mediaIds))]),
    sensitizedAccountIds(env.DB, accountIds),
    listStatusCards(env.DB, noteIds),
    findStatusQuotePolicies(env.DB, noteIds),
    viewerId
      ? followedAccountIds(
          env.DB,
          viewerId,
          notes.map((note) => note.accountId),
        )
      : ok(new Set<string>()),
    listStatusReplyLinks(env.DB, noteIds),
    listStatusMentions(env.DB, noteIds),
    findMentionedAccounts(env.DB, noteIds),
    taggedCollectionDocuments(
      env,
      identity,
      viewerId,
      notes.map((note) => StatusTarget.local(note.id)),
    ),
  ]);
  return {
    accounts,
    interactions,
    polls,
    media,
    sensitized,
    cards,
    policies,
    following,
    replyLinks,
    mentions,
    mentionedAccounts,
    taggedCollectionsOf,
  };
};

type StatusParts = Awaited<ReturnType<typeof readStatusParts>>;

/** The entries of both reads; an error when either failed. */
const mergedMaps = <K, V>(
  left: Result<ReadonlyMap<K, V>, RepositoryError>,
  right: Result<ReadonlyMap<K, V>, RepositoryError>,
): Result<Map<K, V>, RepositoryError> =>
  left.andThen((first) => right.map((second) => new Map([...first, ...second])));

const mergedSets = (
  left: Result<ReadonlySet<string>, RepositoryError>,
  right: Result<ReadonlySet<string>, RepositoryError>,
): Result<Set<string>, RepositoryError> =>
  left.andThen((first) => right.map((second) => new Set([...first, ...second])));

/** {@link readStatusParts} of two disjoint sets of statuses, as one read of both gives them. */
const mergedParts = (left: StatusParts, right: StatusParts): StatusParts => ({
  accounts: mergedMaps(left.accounts, right.accounts),
  interactions: mergedMaps(left.interactions, right.interactions),
  polls: mergedMaps(left.polls, right.polls),
  media: mergedMaps(left.media, right.media),
  sensitized: mergedSets(left.sensitized, right.sensitized),
  cards: mergedMaps(left.cards, right.cards),
  policies: mergedMaps(left.policies, right.policies),
  following: mergedSets(left.following, right.following),
  replyLinks: mergedMaps(left.replyLinks, right.replyLinks),
  mentions: mergedMaps(left.mentions, right.mentions),
  mentionedAccounts: mergedMaps(left.mentionedAccounts, right.mentionedAccounts),
  taggedCollectionsOf: (status) => [
    ...left.taggedCollectionsOf(status),
    ...right.taggedCollectionsOf(status),
  ],
});

/** The statuses rendered in full, and how each renders shown inside a quote. */
const renderLocalStatuses = async (
  env: Env,
  identity: InstanceIdentity,
  statuses: ReadonlyArray<LocalStatus>,
  viewerId: string | undefined,
  authors: StatusAuthors,
  held: ReadonlyArray<FoundStatus> = [],
): Promise<
  Result<
    Readonly<{
      documents: ApiStatusJSON[];
      shallow: (status: LocalStatus) => ApiQuotedStatusJSON | undefined;
    }>,
    RepositoryError
  >
> => {
  const instanceEmojis = await loadCustomEmojis(env, identity.mediaPublicBaseUrl);

  const byId = new Map<string, LocalStatus>();
  const heldRemotes = new Map<string, RemoteStatus>();
  for (const found of held) {
    if (found.kind === "LocalStatus") {
      byId.set(found.status.id, found.status);
    } else {
      heldRemotes.set(found.status.id, found.status);
    }
  }
  for (const status of statuses) {
    byId.set(status.id, status);
  }

  // Resolve reblog targets, including reblog-of-reblog.
  for (let pass = 0; pass < 4; pass += 1) {
    const pointedAt = (status: LocalStatus): string | null =>
      status.kind === "LocalReblog" && status.target.kind === "LocalStatus"
        ? status.target.statusId
        : null;
    const missing = new Set(
      [...byId.values()].flatMap((status) => {
        const id = pointedAt(status);
        return id && id.length > 0 && !byId.has(id) ? [id] : [];
      }),
    );
    if (missing.size === 0) {
      break;
    }
    const loaded = await findStatusesByIds(env.DB, [...missing]);
    if (loaded.isErr()) {
      break;
    }
    let added = 0;
    for (const [id, status] of loaded.value) {
      if (!byId.has(id)) {
        byId.set(id, status);
        added += 1;
      }
    }
    if (added === 0) {
      break;
    }
  }

  // What renders: the statuses given, what they boost, and what they quote.
  const shown = new Map<string, LocalStatus>();
  const show = (status: LocalStatus): void => {
    if (shown.has(status.id)) {
      return;
    }
    shown.set(status.id, status);
    if (status.kind === "LocalReblog" && status.target.kind === "LocalStatus") {
      const target = byId.get(status.target.statusId);
      if (target) {
        show(target);
      }
    }
  };
  statuses.forEach(show);

  // Quotes point at another note; load the quoted statuses so the quote can be
  // rendered, then read every quote of the shown notes.
  const noteTargetsOf = (statuses: Iterable<LocalStatus>) =>
    [...statuses].filter(LocalStatus.isNote).map((status) => StatusTarget.local(status.id));
  const loadQuotes = async (statuses: Iterable<LocalStatus>) => {
    const result = await findQuotesByQuoting(env.DB, noteTargetsOf(statuses));
    return result.isOk() ? result.value : new Map<string, QuoteValue>();
  };
  const localQuotedIds = (quotes: ReadonlyMap<string, QuoteValue>): string[] => [
    ...new Set(
      [...quotes.values()].flatMap(({ quoted }) =>
        quoted.kind === "LocalStatus" ? [quoted.statusId] : [],
      ),
    ),
  ];
  const loadMissing = async (ids: ReadonlyArray<string>): Promise<void> => {
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length === 0) {
      return;
    }
    const loaded = await findStatusesByIds(env.DB, missing);
    for (const [id, status] of loaded.isOk() ? loaded.value : []) {
      byId.set(id, status);
    }
  };
  // Most pages quote nothing, so what the statuses render from is read beside
  // their quotes, and the quoted statuses' share after it.
  const authorIdsOf = (statuses: Iterable<LocalStatus>): string[] => [
    ...new Set([...statuses].map((status) => status.accountId)),
  ];
  const givenAuthorIds = authorIdsOf(shown.values());
  let authorReads = startLocalAccountReads(env.DB, givenAuthorIds);
  const [givenQuotes, givenParts, mutedRoots] = await Promise.all([
    loadQuotes(shown.values()),
    readStatusParts(env, identity, [...shown.values()], viewerId),
    viewerId ? listStatusMuteRoots(env.DB, viewerId) : undefined,
  ]);
  let quotes = givenQuotes;
  let parts = givenParts;
  const quotedIds = localQuotedIds(quotes);
  await loadMissing(quotedIds);
  const quotedShown = quotedIds.flatMap((id) => {
    const status = byId.get(id);
    return status && !shown.has(id) ? [status] : [];
  });
  if (quotedShown.length > 0) {
    for (const status of quotedShown) {
      shown.set(status.id, status);
    }
    const authorIds = authorIdsOf(shown.values());
    if (authorIds.length > givenAuthorIds.length) {
      authorReads = startLocalAccountReads(env.DB, authorIds);
    }
    const [quotedQuotes, quotedParts] = await Promise.all([
      loadQuotes(quotedShown),
      readStatusParts(env, identity, quotedShown, viewerId),
    ]);
    quotes = new Map([...quotes, ...quotedQuotes]);
    parts = mergedParts(parts, quotedParts);
  }
  // A quoted status shows its own quote by id, under the state the viewer
  // sees it in: load the local statuses those quotes name too.
  await loadMissing(localQuotedIds(quotes));

  const allStatuses = [...shown.values()];
  const {
    accounts: accountsResult,
    interactions: interactionsResult,
    polls: pollsResult,
    media: mediaResult,
    sensitized: sensitizedResult,
    cards: cardsResult,
    policies: policiesResult,
    following: viewerFollowing,
    replyLinks,
    mentions: mentionsResult,
    mentionedAccounts: mentionedLocals,
    taggedCollectionsOf,
  } = parts;

  if (accountsResult.isErr()) {
    return err(accountsResult.error);
  }
  const accounts = accountsResult.value;
  const interactions = interactionsResult.isOk()
    ? interactionsResult.value
    : new Map<string, StatusInteractionCounts>();
  const polls = pollsResult.isOk() ? pollsResult.value : new Map<string, PollRecord>();
  const mediaById = mediaResult.isOk() ? mediaResult.value : new Map<string, MediaRow>();
  const sensitizedIds = sensitizedResult.isOk() ? sensitizedResult.value : new Set<string>();
  const cards = new Map(
    [...(cardsResult.isOk() ? cardsResult.value : [])].flatMap(
      ([statusId, raw]): [string, ApiPreviewCardJSON][] => {
        const card = parseCardJson(raw);
        return card ? [[statusId, cardDocument(card)]] : [];
      },
    ),
  );
  const quotePolicies = policiesResult.isOk()
    ? policiesResult.value
    : new Map<string, QuotePolicy>();
  // A reply to a cached remote status names it by URI.
  const replyUris = replyLinks.map(
    (links) =>
      new Map(
        [...links].flatMap(([statusId, entry]) =>
          entry.inReplyToUri === undefined ? [] : [[statusId, entry.inReplyToUri] as const],
        ),
      ),
  );
  const followedByIds = viewerFollowing.isOk() ? viewerFollowing.value : new Set<string>();
  const mutedSet = mutedRoots?.isOk() ? mutedRoots.value : new Set<string>();
  const mentions = mentionsResult.isOk()
    ? mentionsResult.value
    : new Map<string, { accountIds: ReadonlyArray<string>; actorUris: ReadonlyArray<string> }>();

  const [presented, threadRoots, replyParents, mentionedActors] = await Promise.all([
    presentedAccounts(
      env,
      identity,
      viewerId,
      [...accounts.values()],
      [],
      instanceEmojis,
      authorReads,
    ),
    mutedSet.size > 0 ? resolveThreadRootStatusIds(env.DB, [...byId.values()]) : undefined,
    replyUris.isOk() && replyUris.value.size > 0
      ? findRemoteStatusRefsByObjectUris(env.DB, [...replyUris.value.values()])
      : undefined,
    findRemoteActorsByUris(
      env.DB,
      [...mentions.values()].flatMap((entry) => entry.actorUris),
    ),
  ]);
  if (presented.isErr()) {
    return err(presented.error);
  }
  const authorOf = (status: LocalStatus): PresentedAccount | undefined =>
    presented.value.get(status.accountId);

  const noteDocs = new Map<string, ApiOriginalStatusJSON>();
  const rootById = threadRoots?.isOk() ? threadRoots.value : undefined;
  for (const status of allStatuses) {
    if (status.kind !== "LocalNote") {
      continue;
    }
    const account = accounts.get(status.accountId);
    const author = authorOf(status);
    if (!account || !author) {
      continue;
    }
    const root = rootById?.get(status.id);
    noteDocs.set(
      status.id,
      buildLocalNoteDocument(
        identity,
        status,
        account,
        author.document,
        interactions.get(status.id) ?? NO_STATUS_INTERACTIONS,
        polls.get(status.id),
        mediaById,
        inReplyToAccountId(
          (replyLinks.isOk() ? replyLinks.value.get(status.id)?.link : undefined) ?? {
            kind: "NotReply",
          },
        ),
        instanceEmojis,
        root !== undefined && mutedSet.has(root),
        sensitizedIds.has(status.accountId),
        cards.get(status.id) ?? null,
        taggedCollectionsOf(StatusTarget.local(status.id)),
      ),
    );
  }

  // A reply to a cached remote status names it by URI; render its id.
  if (replyUris.isOk()) {
    for (const [statusId, uri] of replyUris.value) {
      const parent = replyParents?.isOk() ? replyParents.value.get(uri) : undefined;
      const document = noteDocs.get(statusId);
      if (parent && document) {
        document.in_reply_to_id = parent.id;
      }
    }
  }

  // Mentions render as Mastodon's Mention entities, local and remote alike.
  const mentionedAccount = (id: string): LocalAccount | undefined =>
    accounts.get(id) ?? (mentionedLocals.isOk() ? mentionedLocals.value.get(id) : undefined);
  for (const [statusId, entry] of mentions) {
    const document = noteDocs.get(statusId);
    if (!document) {
      continue;
    }
    document.mentions = mentionEntities(identity, entry, mentionedAccount, (actorUri) =>
      mentionedActors.isOk() ? mentionedActors.value.get(actorUri) : undefined,
    );
  }

  // Boosts wrap the boosted status as the viewer sees it, a suspended author's
  // too; a quote shows its status only while the viewer may see it and its
  // author is available.
  const boosted = boostedStatusAuthors(authors);
  const boostedRemoteIds = allStatuses.flatMap((status) =>
    status.kind === "LocalReblog" && status.target.kind === "RemoteStatus"
      ? [status.target.statusId]
      : [],
  );
  const quotedRemoteIds = [...quotes.values()].flatMap(({ quoted }) =>
    quoted.kind === "RemoteStatus" ? [quoted.statusId] : [],
  );
  const remoteTargets = await findRemoteStatusesByIds(
    env.DB,
    [...boostedRemoteIds, ...quotedRemoteIds].filter((id) => !heldRemotes.has(id)),
  );
  if (remoteTargets.isErr()) {
    return err(remoteTargets.error);
  }
  const remotesOf = (ids: ReadonlyArray<string>) =>
    ids.flatMap((id) => {
      const status = heldRemotes.get(id) ?? remoteTargets.value.get(id);
      return status ? [status] : [];
    });
  const quotedLocals = [...quotes.values()].flatMap(({ quoted }) => {
    const status = quoted.kind === "LocalStatus" ? byId.get(quoted.statusId) : undefined;
    return status ? [status] : [];
  });
  const quotedAccess = await quotedStatusAccess(
    env.DB,
    quotedLocals,
    remotesOf(quotedRemoteIds),
    viewerId,
  );
  if (quotedAccess.isErr()) {
    return err(quotedAccess.error);
  }
  const accessOf = quotedAccess.value;
  const [remoteRendered, quotedRemoteRendered] = await Promise.all([
    mastodonRemoteStatuses(env, identity, remotesOf(boostedRemoteIds), viewerId, boosted),
    mastodonShallowRemoteStatuses(
      env,
      identity,
      remotesOf(quotedRemoteIds).filter((status) =>
        isQuotedStatusShown(accessOf(StatusTarget.remote(status.id))),
      ),
      viewerId,
    ),
  ]);
  if (remoteRendered.isErr()) {
    return err(remoteRendered.error);
  }
  if (quotedRemoteRendered.isErr()) {
    return err(quotedRemoteRendered.error);
  }
  const remoteDocs = documentsById(remoteRendered.value);
  const quotedRemoteDocs = documentsById(quotedRemoteRendered.value);
  // A local status shown inside a quote shows its own quote by id only, as
  // Mastodon's `ShallowQuoteSerializer`, which ends the nesting.
  const shallowQuoteOf = (statusId: string): ApiShallowQuoteJSON | null => {
    const quote = quotes.get(statusId);
    if (!quote) {
      return null;
    }
    const { quoted } = quote;
    return mastodonShallowQuote(
      quote.state,
      quoted.kind === "Unresolved" ? null : quoted.statusId,
      () => (quoted.kind === "Unresolved" ? "Gone" : accessOf(quoted)),
    );
  };
  const shallowLocalDocument = (statusId: string): ApiQuotedStatusJSON | undefined => {
    const document = noteDocs.get(statusId);
    return document && { ...document, quote: shallowQuoteOf(statusId) };
  };
  const quotedDocument = (quoted: StatusTargetValue): QuotedDocument => {
    const access = accessOf(quoted);
    if (access === "Gone") {
      return undefined;
    }
    if (!isQuotedStatusShown(access)) {
      return "Unauthorized";
    }
    const local = quoted.kind === "LocalStatus" ? byId.get(quoted.statusId) : undefined;
    const author = local && authorOf(local);
    const document =
      quoted.kind === "RemoteStatus"
        ? quotedRemoteDocs.get(quoted.statusId)
        : author && StatusAuthors.available(author.presentation)
          ? shallowLocalDocument(quoted.statusId)
          : undefined;
    return document ? { access, document } : "Unauthorized";
  };

  for (const status of allStatuses) {
    if (status.kind !== "LocalNote") {
      continue;
    }
    const document = noteDocs.get(status.id);
    const account = accounts.get(status.accountId);
    if (!document || !account) {
      continue;
    }
    const quote = quotes.get(status.id);
    if (quote) {
      const { quoted } = quote;
      document.quote = mastodonQuote(quote.state, () =>
        quoted.kind === "Unresolved" ? undefined : quotedDocument(quoted),
      );
    }
    const policy = quoteInteractionPolicy(
      noteQuotePolicy(account, status, quotePolicies.get(status.id)),
    );
    document.quote_approval = {
      automatic: policy.automatic,
      manual: policy.manual,
      current_user: QuoteInteractionPolicy.forViewer(
        policy,
        status.visibility,
        viewerId === undefined
          ? undefined
          : {
              viewerIsAuthor: viewerId === status.accountId,
              viewerFollowsAuthor: followedByIds.has(status.accountId),
              // A local policy never names the author's `following`.
              authorFollowsViewer: false,
            },
      ),
    };
  }

  const renderNote = (
    status: LocalStatus,
    rule: StatusAuthors,
  ): ApiOriginalStatusJSON | undefined => {
    const author = authorOf(status);
    return author && rule(author.presentation) && status.kind === "LocalNote"
      ? noteDocs.get(status.id)
      : undefined;
  };
  const render = (status: LocalStatus, rule: StatusAuthors): ApiStatusJSON | undefined => {
    const author = authorOf(status);
    if (!author || !rule(author.presentation)) {
      return undefined;
    }
    if (status.kind === "LocalNote") {
      return noteDocs.get(status.id);
    }
    const local = byId.get(status.target.statusId);
    // A boost wraps an original status; boosting a boost boosts its original.
    const wrapped =
      status.target.kind === "RemoteStatus"
        ? remoteDocs.get(status.target.statusId)
        : local && renderNote(local, boosted);
    if (!wrapped) {
      return undefined;
    }
    return {
      ...wrapped,
      id: status.id,
      reblog: wrapped,
      account: author.document,
      created_at: status.createdAt,
      // The boost's own visibility, which may be narrower than the original's.
      visibility: Visibility.toRest(status.visibility),
      // A boost tags no collection of its own (`Status#tagged_objects`).
      tagged_collections: [],
    };
  };

  return ok({
    documents: statuses.flatMap((status) => {
      const document = render(status, authors);
      return document ? [document] : [];
    }),
    shallow: (status) =>
      renderNote(status, StatusAuthors.available) && shallowLocalDocument(status.id),
  });
};
