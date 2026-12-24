import { InstanceLimits } from "@tstodon/core";
import type { ApiStatusJSON } from "@tstodon/api";
import { afterResponse } from "./after-response";
import type {
  LocalAccount,
  LocalNote,
  RemoteActor,
  StatusTargetValue,
  ThreadStatus,
  ValidatedStatusDraft,
} from "@tstodon/domain";
import {
  InstanceIdentity,
  LocalStatus,
  NoteThread,
  StatusId,
  StatusTarget,
  Visibility,
} from "@tstodon/domain";
import { err, ok, type Result } from "neverthrow";
import { nowInstant } from "./clock";
import { type RepositoryError, storeAlone } from "./d1";
import { enqueueLocalActivity } from "./delivery";
import { synchronizesFollowers } from "./followers-synchronization";
import { formatPostText } from "./html";
import { newEntityId } from "./ids";
import { findMediaById, parseMediaFocus, updateMediaMetadata } from "./media-store";
import { statusMentionStatements, statusRemoteMentionStatements } from "./mention-store";
import { mentionLinks, type ResolvedMentions, resolveMentions } from "./mention-resolve";
import { noteCreateActivity } from "./activitypub";
import { readNoteObject, requestQuoteApproval } from "./local-note-object";
import { deferStatusActivity } from "./pending-status-federation";
import { judgeAhead, judgedWrites, mentionedPost, notifyAccount } from "./notify";
import { federationAllowHosts } from "./runtime-config";
import { schedulePollEnd } from "./poll-expiry";
import { insertPoll } from "./poll-store";
import { extractFirstUrl, startLinkCard } from "./link-card";
import { linkTaggedCollections } from "./tagged-collections";
import type { MediaAttribute } from "./status-body-schema";
import { notifyLocalNoteFollowers } from "./local-note-follower-notifications";
import { mastodonStatus } from "./local-status-documents";
import { insertStatusQuote, quotePolicyStatement, type QuotePolicy } from "./quote-store";
import { insertLocalNote, listStatusReplyLinks, statusReplyUriStatement } from "./status-store";
import { startHomeFanOut } from "./home-fan-out";
import { startPublicFanOut } from "./public-fan-out";
import { publishConversationUpdate } from "./conversation-stream";
import { publishToAccount } from "./stream-publish";

/** Inline media metadata accepted on create (`media_attributes`). */
export type PublishMediaAttributes = ReadonlyArray<MediaAttribute>;

export type PublishPoll = Readonly<{
  options: ReadonlyArray<string>;
  expiresIn: number;
  multiple: boolean;
  hideTotals: boolean;
}>;

/**
 * Who wrote a quoted status: a local account, whose acceptance is implicit, or
 * a remote actor, who is asked with a `QuoteRequest`.
 */
export type QuotedAuthor =
  | Readonly<{ kind: "Local"; accountId: string }>
  | Readonly<{ kind: "Remote"; actor: RemoteActor }>;

export type PublishNoteInput = Readonly<{
  draft: ValidatedStatusDraft;
  /** The status answered, local or cached remote. */
  replyTo: ThreadStatus | null;
  mediaAttributes: ReadonlyArray<MediaAttribute>;
  poll: PublishPoll | null;
  /** The quoted status, its author, and the `quote-inline` paragraph. */
  quote: Readonly<{
    quoted: StatusTargetValue;
    quotedAuthor: QuotedAuthor;
    inlineHtml: string;
  }> | null;
  /** The local accounts the text mentions, when already read. */
  mentionedLocals?: Result<ReadonlyArray<LocalAccount>, RepositoryError>;
  /** Who may quote the new status; `null` keeps the account default. */
  quotePolicy: QuotePolicy | null;
}>;

export type MediaMetadataUpdate = Parameters<typeof updateMediaMetadata>[1];

/**
 * What `media_attributes` change of the status's media (`mediaIds`): a
 * description or a focus that differs from the stored one, as Mastodon's
 * `MediaAttachment#significantly_changed?`. An attribute for other media,
 * or one that repeats what is stored, changes nothing. The caller has
 * checked each description against the limit (`mediaDescriptionsFit`).
 */
export const mediaAttributeChanges = async (
  db: D1Database,
  accountId: string,
  mediaIds: ReadonlyArray<string>,
  attributes: PublishMediaAttributes,
): Promise<Result<ReadonlyArray<MediaMetadataUpdate>, RepositoryError>> => {
  const changes: MediaMetadataUpdate[] = [];
  for (const attribute of attributes) {
    const found = await findMediaById(db, attribute.id);
    if (found.isErr()) {
      return err(found.error);
    }
    const media = found.value;
    if (!media || media.account_id !== accountId || !mediaIds.includes(media.id)) {
      continue;
    }
    const focus = attribute.focus === undefined ? undefined : parseMediaFocus(attribute.focus);
    const focusX = focus?.x ?? media.focus_x;
    const focusY = focus?.y ?? media.focus_y;
    const description =
      attribute.description === undefined
        ? media.description
        : attribute.description.trim().length > 0
          ? attribute.description
          : null;
    if (description !== media.description || focusX !== media.focus_x || focusY !== media.focus_y) {
      changes.push({ id: media.id, accountId, description, focusX, focusY });
    }
  }
  return ok(changes);
};

/** Store the media metadata `mediaAttributeChanges` found. */
export const writeMediaAttributes = async (
  db: D1Database,
  changes: ReadonlyArray<MediaMetadataUpdate>,
): Promise<Result<void, RepositoryError>> => {
  for (const change of changes) {
    const updated = await updateMediaMetadata(db, change);
    if (updated.isErr()) {
      return err(updated.error);
    }
  }
  return ok(undefined);
};

/**
 * Where the new local note `noteId` sits in its thread, by whom it answers
 * as stored when it was published ({@link NoteThread.of}). Only a reply to
 * its author's own status can answer its author, so only that one is read.
 */
const noteThread = async (
  db: D1Database,
  noteId: string,
  replyTo: ThreadStatus | null,
  authorId: string,
): Promise<Result<NoteThread, RepositoryError>> => {
  if (replyTo === null) {
    return ok({ kind: "Root" });
  }
  if (replyTo.kind !== "Local" || replyTo.status.accountId !== authorId) {
    return ok({ kind: "ReplyToOther" });
  }
  const links = await listStatusReplyLinks(db, [noteId]);
  return links.map((found) =>
    NoteThread.of(found.get(noteId)?.link ?? { kind: "NotReply" }, {
      kind: "LocalAccount",
      accountId: authorId,
    }),
  );
};

/** A published note and its author's view of it (as `GET /api/v1/statuses/:id` renders it). */
export type PublishedNote = Readonly<{
  note: LocalNote;
  document: Result<ApiStatusJSON | undefined, RepositoryError>;
}>;

/**
 * Publish a validated local note: row, poll, preview card, inline media
 * metadata, mentions and their notifications, the queued notifications of
 * `notify` followers, the ActivityPub `Create`, and the streaming event.
 * Shared by `POST
 * /api/v1/statuses` and the scheduled-status publisher so both behave the same.
 */
export const publishLocalNote = async (
  env: Env,
  identity: InstanceIdentity,
  user: LocalAccount,
  input: PublishNoteInput,
): Promise<Result<PublishedNote, RepositoryError>> => {
  const id = StatusId.parse(newEntityId());
  if (id.isErr()) {
    return err({ kind: "RepositoryError", message: "invalid status id" });
  }
  // Resolved before the note is written: its HTML links the mentions that resolve.
  const resolved = await resolveMentions(env, identity, input.draft.text, input.mentionedLocals);
  if (resolved.isErr()) {
    return err(resolved.error);
  }
  const mentionedAccounts = resolved.value.locals;
  const remoteMentions = resolved.value.remotes;
  const html = formatPostText(input.draft.text, {
    identity,
    mentions: mentionLinks(identity, resolved.value),
  });
  const note = LocalStatus.publish(
    id.value,
    user.id,
    input.draft,
    nowInstant(),
    input.quote ? `${input.quote.inlineHtml}${html}` : html,
    input.replyTo?.kind === "Local" ? input.replyTo.status.id : null,
  );
  const quotedAuthor = input.quote?.quotedAuthor;
  const inserted = await insertLocalNote(env.DB, note, [
    // `in_reply_to_id` references local statuses only; a remote parent is kept by URI.
    ...(input.replyTo?.kind === "Remote"
      ? [statusReplyUriStatement(env.DB, note.id, input.replyTo.status)]
      : []),
    // The policy is frozen with the status, so a later account default change
    // cannot loosen or tighten quotes that already exist.
    ...(input.quotePolicy ? [quotePolicyStatement(env.DB, note.id, input.quotePolicy)] : []),
    // The quoted author gets a silent mention, as Mastodon's
    // `Quote#ensure_quoted_access`, so it may read a followers-only quote.
    ...statusMentionStatements(env.DB, note.id, {
      mentioned: mentionedAccounts.map((account) => account.id),
      addressed: quotedAuthor?.kind === "Local" ? [quotedAuthor.accountId] : [],
    }),
    ...statusRemoteMentionStatements(env.DB, note.id, {
      mentioned: remoteMentions.map((actor) => actor.actorUri),
      addressed: quotedAuthor?.kind === "Remote" ? [quotedAuthor.actor.actorUri] : [],
    }),
  ]);
  if (inserted.isErr()) {
    return err(inserted.error);
  }
  // A local quoted author's acceptance is implicit; a remote one is asked, by
  // a `QuoteRequest` whose id the quote keeps to match the answer.
  const quoteId = newEntityId();
  const quoteRequestUri = `${InstanceIdentity.actorUrl(identity, user.username)}/quote_requests/${quoteId}`;
  if (input.quote) {
    const quote = await insertStatusQuote(env.DB, {
      id: quoteId,
      quoting: StatusTarget.local(note.id),
      quoted: input.quote.quoted,
      state:
        input.quote.quotedAuthor.kind === "Local"
          ? { kind: "Accepted", approval: { kind: "Implicit" } }
          : { kind: "Pending" },
      legacy: false,
      activityUri: input.quote.quotedAuthor.kind === "Local" ? undefined : quoteRequestUri,
      createdAt: nowInstant(),
    });
    if (quote.isErr()) {
      return err(quote.error);
    }
  }
  if (quotedAuthor?.kind === "Local" && quotedAuthor.accountId !== user.id) {
    const notified = await notifyAccount(env, {
      accountId: quotedAuthor.accountId,
      fromAccountId: user.id,
      kind: "quote",
      statusId: note.id,
    });
    if (notified.isErr()) {
      return err(notified.error);
    }
  }
  if (input.poll && input.poll.options.length >= 2) {
    const expiresIn = Number.isFinite(input.poll.expiresIn)
      ? Math.min(
          Math.max(input.poll.expiresIn, InstanceLimits.poll.minExpirationSeconds),
          InstanceLimits.poll.maxExpirationSeconds,
        )
      : 86400;
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    const poll = await insertPoll(env.DB, {
      statusId: note.id,
      multiple: input.poll.multiple,
      expiresAt,
      options: [...input.poll.options],
      hideTotals: input.poll.hideTotals,
    });
    if (poll.isErr()) {
      return err(poll.error);
    }
    await schedulePollEnd(env, { kind: "LocalPoll", pollId: poll.value }, expiresAt);
  }
  startLinkCard(env, "Status", note.id, extractFirstUrl(note.text));
  const linked = await linkTaggedCollections(env, identity, note, "Posted");
  if (linked.isErr()) {
    return err(linked.error);
  }
  const attributes = await mediaAttributeChanges(
    env.DB,
    user.id,
    note.mediaIds,
    input.mediaAttributes,
  );
  const attributesWritten = attributes.isOk()
    ? await writeMediaAttributes(env.DB, attributes.value)
    : err(attributes.error);
  if (attributesWritten.isErr()) {
    return err(attributesWritten.error);
  }
  // All the note is made of is stored by now. Its author's own view of it (the
  // response and the author's stream event both send it) only reads, so it
  // renders while the note is announced. A render that fails sends no event.
  const [document, announced] = await Promise.all([
    mastodonStatus(env, identity, note, user.id),
    announceLocalNote(env, identity, user, input, note, resolved.value, quoteRequestUri),
  ]);
  if (announced.isErr()) {
    return err(announced.error);
  }
  // Stream events and fan-outs wait until the response is ready.
  afterResponse("LocalNoteFanOutFailed", async () => {
    if (document.isOk() && document.value) {
      await publishToAccount(env, user.id, { kind: "update", payload: document.value });
    }
    if (note.visibility.kind === "Direct") {
      await publishConversationUpdate(
        env,
        identity,
        [user.id, ...mentionedAccounts.map((account) => account.id)],
        note.id,
      );
    }
    await startHomeFanOut(env, {
      event: "update",
      entryId: note.id,
      author: { kind: "LocalAccount", accountId: user.id },
    });
    if (note.visibility.kind === "Public") {
      await startPublicFanOut(env, { event: "update", entryId: note.id });
    }
  });
  return ok({ note, document });
};

/**
 * Tell others of a stored note: the notifications of the accounts it
 * mentions, the queued ones of `notify` followers, and the ActivityPub
 * `Create`, with a `QuoteRequest` under `quoteRequestUri` to a remote quoted
 * author. The reads run at once; the mentions' notifications and the `Create`
 * are then stored in one batch.
 */
const announceLocalNote = async (
  env: Env,
  identity: InstanceIdentity,
  user: LocalAccount,
  input: PublishNoteInput,
  note: LocalNote,
  resolved: ResolvedMentions,
  quoteRequestUri: string,
): Promise<Result<void, RepositoryError>> => {
  const mentionedAccounts = resolved.locals;
  const remoteMentions = resolved.remotes;
  const quotedAuthor = input.quote?.quotedAuthor;
  const post = mentionedPost(
    [
      ...mentionedAccounts.map((account) => account.id),
      ...remoteMentions.map((actor) => actor.actorUri),
    ],
    input.replyTo ?? undefined,
  );
  // A direct or limited note goes only to the remote accounts it mentions or quotes; with
  // none, nothing leaves the instance.
  const federates = !(
    Visibility.requiresMention(note.visibility) &&
    remoteMentions.length === 0 &&
    quotedAuthor?.kind !== "Remote"
  );
  const judgeMentions = Promise.all(
    mentionedAccounts
      .filter((mentioned) => mentioned.id !== user.id)
      .map((mentioned) =>
        judgeAhead(
          env,
          { accountId: mentioned.id, fromAccountId: user.id, kind: "mention", statusId: note.id },
          post,
        ),
      ),
  );
  // Followers who asked for notifications on this account's posts get a
  // `status` notification when the note reaches their home, from queued
  // jobs a page of followers at a time. The notification policy still
  // decides delivery.
  const notifyFollowers = async (): Promise<Result<void, RepositoryError>> => {
    const thread = await noteThread(env.DB, note.id, input.replyTo, user.id);
    return thread.isErr()
      ? err(thread.error)
      : notifyLocalNoteFollowers(env, note, {
          visibility: note.visibility,
          thread: thread.value,
          language: note.language,
          addressed: new Set(mentionedAccounts.map((account) => account.id)),
        });
  };
  const [judged, followersNotified, allowHosts, federated] = await Promise.all([
    judgeMentions,
    notifyFollowers(),
    // What signing the `Create` asks (`deliveredActivity`), of a note it signs.
    federates && !Visibility.isRestricted(note.visibility) ? federationAllowHosts(env) : undefined,
    // The note, its media and its quote are already stored, so a failure to
    // read them back neither federates it without them nor fails it half
    // done: its `Create` is retried later (FED-14).
    federates ? readNoteObject(env, identity, user, note, "Create") : undefined,
  ]);
  // The note is stored: failing the publish now would leave it unfederated
  // and have the client post it again. The notifications are lost instead.
  if (followersNotified.isErr()) {
    console.error(
      JSON.stringify({
        kind: "StatusNotificationsNotQueued",
        statusId: note.id,
        error: followersNotified.error.message,
      }),
    );
  }
  // Stored in one batch with the `Create`, when there is one.
  const mentionWrites = judgedWrites(env, judged);
  if (!federated?.isOk()) {
    await storeAlone(env.DB, mentionWrites);
  }
  if (federated?.isErr()) {
    console.error(
      JSON.stringify({
        kind: "StatusNotFederated",
        statusId: note.id,
        cause: federated.error.cause,
      }),
    );
    await deferStatusActivity(env, note.id, "Create");
  }
  const enqueued =
    federated === undefined || federated.isErr()
      ? ok(undefined)
      : await enqueueLocalActivity(
          env,
          user,
          "Create",
          noteCreateActivity(identity, user, federated.value.object),
          {
            synchronizeFollowers: await synchronizesFollowers(env.DB, user.id, note.visibility),
            beside: mentionWrites,
            allowHosts,
          },
        );
  if (enqueued.isErr()) {
    return err(
      enqueued.error.kind === "RepositoryError"
        ? enqueued.error
        : {
            kind: "RepositoryError" as const,
            message:
              enqueued.error.kind === "QueueSendFailed"
                ? enqueued.error.message
                : "invalid activity id",
          },
    );
  }
  if (federated?.isOk() && quotedAuthor?.kind === "Remote") {
    await requestQuoteApproval(env, identity, user, note, federated.value, {
      uri: quoteRequestUri,
      inboxUri: quotedAuthor.actor.inboxUri,
    });
  }
  return ok(undefined);
};
