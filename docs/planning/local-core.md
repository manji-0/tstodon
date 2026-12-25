# Local Core

This is the planning source for `tstodon`'s current slice: a local-only Mastodon-compatible core on Cloudflare Workers. It records what is guaranteed, what is an empty placeholder, and what is out of scope. Behavioral Mastodon parity and a generated upstream route inventory are not claimed here.

## Principles

<!-- constrained-by ../architecture/tstodon-architecture.md#goals -->

- Prefer correct signatures, visibility, ownership, and idempotency over adding routes.
- Keep Hono on HTTP only. Queue, cron, Workflows, and Durable Objects stay on the Worker entrypoint.
- Domain state uses Zod 4.6 `kind` discriminants. HTTP `type` fields stay at the Mastodon JSON boundary.
- Local accounts on this instance are the only guaranteed actors and authors.

## Capability status

<!-- derived-from #principles -->
<!-- constrained-by ../getting-started/development.md#http-routing -->
<!-- dagayn: implemented-by packages/worker/app/routes -->

Labels:

- **implemented** — local accounts can exercise the behavior; tests should cover the main path.
- **placeholder** — the route exists with an empty or conservative response; do not treat it as compatibility. No placeholder routes remain.
- **out of scope** — not in this slice.

### Implemented

| Method | Path                                                |
| ------ | --------------------------------------------------- |
| GET    | `/healthz`                                          |
| GET    | `/login`                                            |
| GET    | `/api/v1/instance`                                  |
| GET    | `/api/v1/instance/rules`                            |
| GET    | `/api/v1/instance/domain_blocks`                    |
| GET    | `/api/v1/instance/translation_languages`            |
| GET    | `/api/v1/instance/languages`                        |
| POST   | `/api/v1/push/subscription`                         |
| GET    | `/api/v1/push/subscription`                         |
| PUT    | `/api/v1/push/subscription`                         |
| DELETE | `/api/v1/push/subscription`                         |
| GET    | `/api/v1/instance/extended_description`             |
| GET    | `/api/v1/instance/privacy_policy`                   |
| GET    | `/api/v1/instance/terms_of_service`                 |
| GET    | `/api/v1/instance/terms_of_service/:date`           |
| GET    | `/api/v2/instance`                                  |
| GET    | `/api/v1/custom_emojis`                             |
| GET    | `/api/v1/admin/custom_emojis`                       |
| POST   | `/api/v1/admin/custom_emojis`                       |
| PATCH  | `/api/v1/admin/custom_emojis/:id`                   |
| DELETE | `/api/v1/admin/custom_emojis/:id`                   |
| GET    | `/api/v1/admin/announcements`                       |
| POST   | `/api/v1/admin/announcements`                       |
| PUT    | `/api/v1/admin/announcements/:id`                   |
| DELETE | `/api/v1/admin/announcements/:id`                   |
| POST   | `/api/v1/admin/announcements/:id/publish`           |
| POST   | `/api/v1/admin/announcements/:id/unpublish`         |
| GET    | `/api/v1/admin/accounts`                            |
| GET    | `/api/v2/admin/accounts`                            |
| POST   | `/api/v1/admin/accounts/:id/silence`                |
| POST   | `/api/v1/admin/accounts/:id/unsilence`              |
| POST   | `/api/v1/admin/accounts/:id/suspend`                |
| POST   | `/api/v1/admin/accounts/:id/unsuspend`              |
| POST   | `/api/v1/admin/accounts/:id/enable`                 |
| POST   | `/api/v1/admin/accounts/:id/sensitize`              |
| POST   | `/api/v1/admin/accounts/:id/unsensitize`            |
| DELETE | `/api/v1/admin/accounts/:id`                        |
| GET    | `/api/v1/admin/domain_blocks`                       |
| GET    | `/api/v1/admin/domain_blocks/:id`                   |
| POST   | `/api/v1/admin/domain_blocks`                       |
| PUT    | `/api/v1/admin/domain_blocks/:id`                   |
| DELETE | `/api/v1/admin/domain_blocks/:id`                   |
| GET    | `/api/v1/admin/domain_allows`                       |
| GET    | `/api/v1/admin/domain_allows/:id`                   |
| POST   | `/api/v1/admin/domain_allows`                       |
| DELETE | `/api/v1/admin/domain_allows/:id`                   |
| GET    | `/api/v1/admin/trends/tags`                         |
| GET    | `/api/v1/admin/trends/links`                        |
| GET    | `/api/v1/admin/trends/statuses`                     |
| POST   | `/api/v1/admin/trends/:kind/:id/approve`            |
| POST   | `/api/v1/admin/trends/:kind/:id/reject`             |
| GET    | `/api/v1/admin/trends/links/publishers`             |
| POST   | `/api/v1/admin/trends/links/publishers/:id/approve` |
| POST   | `/api/v1/admin/trends/links/publishers/:id/reject`  |
| GET    | `/api/v1/admin/ip_blocks`                           |
| GET    | `/api/v1/admin/ip_blocks/:id`                       |
| POST   | `/api/v1/admin/ip_blocks`                           |
| PUT    | `/api/v1/admin/ip_blocks/:id`                       |
| DELETE | `/api/v1/admin/ip_blocks/:id`                       |
| GET    | `/api/v1/admin/tags`                                |
| GET    | `/api/v1/admin/tags/:id`                            |
| PUT    | `/api/v1/admin/tags/:id`                            |
| POST   | `/api/v1/admin/measures`                            |
| POST   | `/api/v1/admin/dimensions`                          |
| POST   | `/api/v1/admin/retention`                           |
| POST   | `/api/v1/admin/accounts/:id/rotate_key`             |
| POST   | `/api/v1/admin/actor_keys/instance_actor`           |
| POST   | `/api/v1/admin/actor_keys/rotate_all`               |
| GET    | `/api/v1/announcements`                             |
| POST   | `/api/v1/announcements/:id/dismiss`                 |
| PUT    | `/api/v1/announcements/:id/reactions/:name`         |
| DELETE | `/api/v1/announcements/:id/reactions/:name`         |
| GET    | `/.well-known/webfinger`                            |
| GET    | `/.well-known/nodeinfo`                             |
| GET    | `/nodeinfo/2.0`                                     |
| POST   | `/api/v1/apps`                                      |
| GET    | `/api/v1/apps/verify_credentials`                   |
| POST   | `/oauth/token`                                      |
| GET    | `/oauth/userinfo`                                   |
| POST   | `/oauth/userinfo`                                   |
| GET    | `/api/v1/accounts/verify_credentials`               |
| PATCH  | `/api/v1/accounts/update_credentials`               |
| DELETE | `/api/v1/profile/avatar`                            |
| DELETE | `/api/v1/profile/header`                            |
| GET    | `/api/v1/accounts/lookup`                           |
| GET    | `/api/v1/accounts/relationships`                    |
| GET    | `/api/v1/accounts/familiar_followers`               |
| GET    | `/api/v1/accounts`                                  |
| GET    | `/api/v1/accounts/:id`                              |
| GET    | `/api/v1/accounts/:id/statuses`                     |
| GET    | `/api/v1/accounts/:id/followers`                    |
| GET    | `/api/v1/accounts/:id/following`                    |
| POST   | `/api/v1/accounts/:id/follow`                       |
| POST   | `/api/v1/accounts/:id/unfollow`                     |
| POST   | `/api/v1/accounts/:id/remove_from_followers`        |
| GET    | `/api/v1/follow_requests`                           |
| POST   | `/api/v1/follow_requests/:id/authorize`             |
| POST   | `/api/v1/follow_requests/:id/reject`                |
| POST   | `/api/v1/accounts/:id/block`                        |
| POST   | `/api/v1/accounts/:id/unblock`                      |
| POST   | `/api/v1/accounts/:id/mute`                         |
| POST   | `/api/v1/accounts/:id/unmute`                       |
| POST   | `/api/v1/accounts/:id/endorse`                      |
| POST   | `/api/v1/accounts/:id/unendorse`                    |
| POST   | `/api/v1/accounts/:id/pin`                          |
| POST   | `/api/v1/accounts/:id/unpin`                        |
| GET    | `/api/v1/endorsements`                              |
| GET    | `/api/v1/accounts/:id/endorsements`                 |
| POST   | `/api/v1/accounts/:id/note`                         |
| GET    | `/api/v1/blocks`                                    |
| GET    | `/api/v1/mutes`                                     |
| GET    | `/api/v1/domain_blocks`                             |
| GET    | `/api/v1/domain_blocks/preview`                     |
| POST   | `/api/v1/domain_blocks`                             |
| DELETE | `/api/v1/domain_blocks`                             |
| POST   | `/api/v1/statuses`                                  |
| GET    | `/api/v1/statuses`                                  |
| GET    | `/api/v1/statuses/:id`                              |
| DELETE | `/api/v1/statuses/:id`                              |
| PUT    | `/api/v1/statuses/:id`                              |
| PATCH  | `/api/v1/statuses/:id`                              |
| GET    | `/api/v1/statuses/:id/history`                      |
| GET    | `/api/v1/statuses/:id/source`                       |
| POST   | `/api/v1/statuses/:id/favourite`                    |
| POST   | `/api/v1/statuses/:id/unfavourite`                  |
| POST   | `/api/v1/statuses/:id/reblog`                       |
| POST   | `/api/v1/statuses/:id/unreblog`                     |
| POST   | `/api/v1/statuses/:id/bookmark`                     |
| POST   | `/api/v1/statuses/:id/unbookmark`                   |
| POST   | `/api/v1/statuses/:id/pin`                          |
| POST   | `/api/v1/statuses/:id/unpin`                        |
| PUT    | `/api/v1/statuses/:id/interaction_policy`           |
| POST   | `/api/v1/statuses/:id/mute`                         |
| POST   | `/api/v1/statuses/:id/unmute`                       |
| POST   | `/api/v1/statuses/:id/translate`                    |
| GET    | `/api/v1/favourites`                                |
| GET    | `/api/v1/bookmarks`                                 |
| GET    | `/api/v1/timelines/public`                          |
| GET    | `/api/v1/timelines/home`                            |
| GET    | `/api/v1/timelines/tag/:hashtag`                    |
| GET    | `/api/v1/timelines/link`                            |
| POST   | `/api/v1/media`                                     |
| POST   | `/api/v2/media`                                     |
| PUT    | `/api/v1/media/:id`                                 |
| DELETE | `/api/v1/media/:id`                                 |
| GET    | `/media/:id`                                        |
| GET    | `/attachments/:accountId/:blobId`                   |
| GET    | `/avatars/:accountId/:blobId`                       |
| GET    | `/headers/:accountId/:blobId`                       |
| GET    | `/api/v1/notifications`                             |
| GET    | `/api/v1/notifications/unread_count`                |
| GET    | `/api/v1/notifications/:id`                         |
| GET    | `/api/v2/notifications/policy`                      |
| GET    | `/api/v1/notifications/policy`                      |
| PATCH  | `/api/v1/notifications/policy`                      |
| PUT    | `/api/v1/notifications/policy`                      |
| PATCH  | `/api/v2/notifications/policy`                      |
| GET    | `/api/v1/notifications/requests`                    |
| GET    | `/api/v1/notifications/requests/:id`                |
| GET    | `/api/v1/notifications/requests/merged`             |
| POST   | `/api/v1/notifications/requests/:id/accept`         |
| POST   | `/api/v1/notifications/requests/:id/dismiss`        |
| POST   | `/api/v1/notifications/requests/accept`             |
| POST   | `/api/v1/notifications/requests/dismiss`            |
| GET    | `/api/v2/notifications`                             |
| GET    | `/api/v2/notifications/unread_count`                |
| GET    | `/api/v2/notifications/:group_key`                  |
| GET    | `/api/v2/notifications/:group_key/accounts`         |
| POST   | `/api/v2/notifications/:group_key/dismiss`          |
| POST   | `/api/v2/filters`                                   |
| GET    | `/api/v2/filters/:id`                               |
| PUT    | `/api/v2/filters/:id`                               |
| DELETE | `/api/v2/filters/:id`                               |
| GET    | `/api/v2/filters/:id/keywords`                      |
| POST   | `/api/v2/filters/:id/keywords`                      |
| GET    | `/api/v2/filters/keywords/:id`                      |
| PUT    | `/api/v2/filters/keywords/:id`                      |
| DELETE | `/api/v2/filters/keywords/:id`                      |
| GET    | `/api/v2/filters/:id/statuses`                      |
| POST   | `/api/v2/filters/:id/statuses`                      |
| GET    | `/api/v2/filters/statuses/:id`                      |
| DELETE | `/api/v2/filters/statuses/:id`                      |
| POST   | `/api/v1/notifications/clear`                       |
| POST   | `/api/v2/notifications/clear`                       |
| POST   | `/api/v1/notifications/:id/dismiss`                 |
| GET    | `/api/v1/polls/:id`                                 |
| POST   | `/api/v1/polls/:id/votes`                           |
| GET    | `/api/v1/filters`                                   |
| POST   | `/api/v1/filters`                                   |
| GET    | `/api/v1/filters/:id`                               |
| PUT    | `/api/v1/filters/:id`                               |
| DELETE | `/api/v1/filters/:id`                               |
| GET    | `/api/v2/filters`                                   |
| POST   | `/api/v1/reports`                                   |
| GET    | `/api/v1/search`                                    |
| GET    | `/api/v2/search`                                    |
| GET    | `/api/v1/statuses/:id/context`                      |
| GET    | `/api/v1_alpha/async_refreshes/:id`                 |
| GET    | `/api/v1/statuses/:id/favourited_by`                |
| GET    | `/api/v1/statuses/:id/reblogged_by`                 |
| GET    | `/api/v1/directory`                                 |
| GET    | `/api/v1/instance/peers`                            |
| GET    | `/api/v1/instance/activity`                         |
| GET    | `/api/v1/trends`                                    |
| GET    | `/api/v1/trends/tags`                               |
| GET    | `/api/v1/trends/statuses`                           |
| GET    | `/api/v1/trends/links`                              |
| GET    | `/api/v1/suggestions`                               |
| GET    | `/api/v2/suggestions`                               |
| DELETE | `/api/v1/suggestions/:account_id`                   |
| GET    | `/api/v1/tags/:name`                                |
| POST   | `/api/v1/tags/:id/follow`                           |
| POST   | `/api/v1/tags/:id/unfollow`                         |
| POST   | `/api/v1/tags/:id/feature`                          |
| POST   | `/api/v1/tags/:id/unfeature`                        |
| GET    | `/api/v1/followed_tags`                             |
| GET    | `/api/v1/featured_tags`                             |
| POST   | `/api/v1/featured_tags`                             |
| DELETE | `/api/v1/featured_tags/:id`                         |
| GET    | `/api/v1/featured_tags/suggestions`                 |
| GET    | `/api/v1/accounts/:id/featured_tags`                |
| GET    | `/api/v1/markers`                                   |
| POST   | `/api/v1/markers`                                   |
| GET    | `/api/v1/conversations`                             |
| POST   | `/api/v1/conversations/:id/read`                    |
| POST   | `/api/v1/conversations/:id/unread`                  |
| GET    | `/api/v1/timelines/direct`                          |
| GET    | `/api/v1/lists`                                     |
| POST   | `/api/v1/lists`                                     |
| GET    | `/api/v1/lists/:id`                                 |
| PUT    | `/api/v1/lists/:id`                                 |
| DELETE | `/api/v1/lists/:id`                                 |
| GET    | `/api/v1/lists/:id/accounts`                        |
| POST   | `/api/v1/lists/:id/accounts`                        |
| DELETE | `/api/v1/lists/:id/accounts`                        |
| GET    | `/api/v1/accounts/:id/lists`                        |
| GET    | `/api/v1/timelines/list/:id`                        |
| GET    | `/api/v1/streaming`                                 |
| GET    | `/users/:username`                                  |
| GET    | `/users/:username/statuses/:id`                     |
| GET    | `/users/:username/statuses/:id/replies`             |
| GET    | `/users/:username/collections/featured`             |
| GET    | `/users/:username/collections/tags`                 |
| GET    | `/users/:username/outbox`                           |
| GET    | `/users/:username/followers`                        |
| GET    | `/users/:username/following`                        |
| POST   | `/users/:username/inbox`                            |
| POST   | `/inbox`                                            |

Search is D1 `LIKE` over local usernames and status text, plus cached remote actors; `GET /api/v1/accounts/search` (user token, `limit` 40/80, `offset`) searches accounts only — the exact match for a complete `@user@domain` handle is prepended on the first page (resolved over WebFinger only with `resolve=true`, answering 503 "Remote data could not be fetched" when that domain is not live), then local accounts and cached remote actors follow, and `following=true` keeps only the accounts the viewer follows (remote ones are dropped, since following a remote actor is not recorded). With `resolve=true`, a `@user@domain` handle is resolved over WebFinger (or an actor URL fetched directly) and cached before being returned; remote status search is not included. Tag timelines merge local public notes with remote public statuses (their tags indexed in `remote_status_tags` from the note's `Hashtag` tag objects when the status is persisted or updated, as Mastodon, not from the hashtags its content reads as, so the primary tag and `any[]`/`all[]`/`none[]` are SQL conditions and paging is exact; rows marked `tags_indexed = 0` are indexed from their stored HTML by the cron `BackfillRemoteTags` job, since the note's `tag` is not kept) and take Mastodon's `local`/`remote` pair — the public timeline takes it too — alongside the extra filters — `any[]`, `all[]`, `none[]` (both the `name[]` and `name` forms, a leading `#` dropped, at most four additional tags applied, `any` first) and `only_media` — the extra filters apply to both halves. Home, list, public, tag, bookmarks, favourites, and account status collections (a cached remote actor's `r_…` statuses included) accept `max_id`, `since_id`, and `min_id` (Mastodon semantics: `max_id` pages older, `since_id` newer newest-first, `min_id` newer oldest-first). A tag document (`/api/v1/tags/:name`) carries a seven-day UTC history derived from public notes; the viewer can follow tags (`/api/v1/tags/:id/follow|unfollow`, `followed_tags`) and feature up to ten of them (`/api/v1/featured_tags`, `.../suggestions`, `POST /api/v1/tags/:id/feature|unfeature`), with `GET /api/v1/accounts/:id/featured_tags` public and featured counts read from the account's public notes. Status create takes `scheduled_at` (at least five minutes ahead, 422 otherwise): the validated params are stored in `scheduled_statuses` and the route answers a ScheduledStatus instead of a Status; `GET/PUT/DELETE /api/v1/scheduled_statuses[/:id]` list (20 by default, max 40, id cursors), reschedule, and delete them, and the cron `PublishScheduledStatuses` job replays due rows through the same publish path as an immediate post (dropping rows for suspended or disabled accounts). Quote posts (`quoted_status_id` on create) quote a local status the author may see: the quoted status's policy — `quote_approval_policy` at its creation or on an edit (`PUT`/`PATCH /api/v1/statuses/:id`), else its author's `default_quote_policy` — decides who may quote it (`public` anyone, `followers` followers and the author, `nobody` the author only; a refusal answers 404 like Mastodon), a followers-only original is quotable only by its author and clamps the quote to followers-only, a direct quote must mention the quoted author, and a quote cannot carry media or a poll or be scheduled. Every local status document carries `quote` (`accepted`/`revoked`/`deleted`, with the quoted status when accepted), `quotes_count`, and `quote_approval.current_user`; `GET /api/v1/statuses/:id/quotes` lists accepted quotes (user token, 20/40, `max_id`/`since_id` with a `Link` header), `POST /api/v1/statuses/:id/quotes/:quoting_status_id/revoke` lets the quoted author withdraw one, a quote notifies that author (`quote`) and an edit of a quoted original notifies each quoter with their quoting status attached (`quoted_update`), and a quote renders an inline `RE:` paragraph when the body does not already link the original (`status_quotes`/`status_quote_policies`); a quote's ActivityPub `Note` (and the actor's status document, and the `Update` after an edit) carries the quoted status URI as `quote`, `quote_uri`, and `_misskey_quote` with the FEP-044f context — only for accepted quotes of local statuses, since inbound quotes and remote-to-remote quote authorization are not processed — and `/api/v2/instance` reports `api_versions.mastodon: 8` for that surface (8 adds `exclude_direct` on account statuses). Status create accepts `in_reply_to_id` and honors the `Idempotency-Key` header (keys map to the created status for an hour per account, so a retry returns the same status; an in-flight key answers 409 and a failed create releases the key); context walks ancestors/descendants with visibility filtering under Mastodon's bounds (anonymous: 40 ancestors / 60 descendants at depth 20; authenticated: up to 4096 of each), returning descendants in id order. Status authors can edit a note (`PUT`/`PATCH /api/v1/statuses/:id`): each edit snapshots the previous revision into `status_edits`, the status `edited_at` appears once `updated_at != created_at`, `GET /api/v1/statuses/:id/history` returns revisions oldest-first with the current version last, `GET /api/v1/statuses/:id/source` returns the raw text and spoiler, the request is the whole revision, as Mastodon's `UpdateStatusService` takes it: the text, content warning, sensitive flag, media and poll it leaves out are removed, a content warning makes the revision sensitive, the language and the quote policy stay when it names none, and the visibility always stays (`StatusRevision.content`); the request's poll replaces the note's, so an edit can add or remove a poll, a poll whose options (compared as sent, before they are trimmed) or `multiple` (left out, it counts as changed) change loses its votes, and one that repeats them keeps its votes and ends `expires_in` after the edit (`hide_totals` left out is false; a poll without `expires_in` answers 422 `Validation failed: Deadline can't be blank`), the delete response carries the raw `text` (with `media_attachments` and `poll`) for delete-and-redraft, and an `Update` activity is delivered to remote followers. Authors can pin up to five non-direct notes (`POST /api/v1/statuses/:id/pin|unpin`, `status_pins`); Boosting (`POST /api/v1/statuses/:id/reblog`) stores the boost's own `visibility` (requested, else the account default; a private/direct original keeps its own visibility so a boost is never more visible than the status it shares), refuses what Mastodon's `StatusPolicy#reblog?` refuses (404 for a direct status, someone else's followers-only post, or one the viewer cannot see; 400 for `visibility=direct`), answers the boost it already has instead of stacking a second one, and shares the original when the target is itself a boost. `GET /api/v1/accounts/:id/statuses?pinned=true` returns them, and that collection also honors `exclude_replies`, `exclude_reblogs`, `exclude_direct`, `only_media`, `tagged`, and `max_id`. A conversation mute (`POST /api/v1/statuses/:id/mute|unmute`) stores the thread root in `status_mutes`, marks every note in the thread `muted`, and hides the thread from the viewer's home, list, and direct timelines and from notifications that reference it; thread roots are resolved by walking `in_reply_to_id`. Polls accept `poll[hide_totals]`: while such a poll has not expired, `votes_count`, `voters_count`, and every option's `votes_count` are null (own votes stay visible); single-choice polls report `voters_count: null` either way, and `POST /api/v1/polls/:id/votes` answers the updated Poll entity. Post limits live in one place (`InstanceLimits` in `@tstodon/core`) and are enforced, not just advertised: 500 characters of text or content warning, up to four media attachments, polls of two to four options of at most 50 characters with the expiry clamped to 5 minutes - 1 month, and media descriptions of at most 1500 characters. `/api/v2/instance` reports the same numbers plus `translation.enabled: false` and `limited_federation` when an allow list is configured. Limited federation is enforced, not just advertised: `FEDERATION_ALLOW_HOSTS` and the runtime `domain_allows` rows (admin `GET`/`POST`/`DELETE /api/v1/admin/domain_allows[/:id]`, 100/200 with id cursors, idempotent create, 422 for a non-hostname) name the only hosts that may federate — outbound fetches and delivery, inbound inbox activities, and link unfurling all refuse any other host — while listed hosts keep the private-IP exemption local e2e setups need; adding the first allowed domain turns limited federation on. Media uploads are accepted only when the file declares one of the advertised `supported_mime_types` (otherwise 422 `UnsupportedMediaType`), and that list is read from `InstanceLimits`. The instance policy documents are config-driven JSON vars (`INSTANCE_EXTENDED_DESCRIPTION` and `INSTANCE_PRIVACY_POLICY` as `{ content, updated_at? }`, `INSTANCE_TERMS_OF_SERVICE` as `{ content, effective_date }`), each answering 404 when unset; `GET /api/v1/instance/terms_of_service/:date` matches the configured effective date. No translation backend is configured: `POST /api/v1/statuses/:id/translate` answers 403 for followers-only or direct statuses and 503 Service Unavailable otherwise, and `GET /api/v1/instance/translation_languages` is an empty object. Web Push subscriptions (`/api/v1/push/subscription`, `push_subscriptions`) take Mastodon's nested form keys or JSON (`subscription[endpoint]` over `https` to a public host, `subscription[keys][p256dh|auth]` checked as a P-256 point and a 16-byte secret, `subscription[standard]`, `data[alerts][…]` for all twelve alert types — alerts left out are off, and the two `admin.*` alerts need an admin — and `data[policy]` of `all`/`followed`/`follower`/`none`, 422 otherwise) and answer the WebPushSubscription entity with the VAPID `server_key` (`VAPID_PRIVATE_JWK`, also `vapid_key` on `/api/v1/apps` and `configuration.vapid` on `/api/v2/instance`). Mastodon keeps one subscription per access token, but these tokens carry no identity of their own, so an account keeps one per push endpoint (a repeat `POST` for the endpoint replaces it) and `GET`/`PUT`/`DELETE` act on the most recently created or updated one; `PUT` changes only the alerts (those left out turn off, as in Mastodon) and the policy. A delivered notification (never one held back as a request) queues one `DeliverPush` job per subscription; the job skips subscriptions whose alert for that type is off or whose policy refuses the sender (`followed`: the recipient follows them, `follower`: they follow the recipient, `none`), encrypts Mastodon's push payload (`notification_id`, `notification_type`, `title`, `body` — the content warning or plain text, 140 characters — `icon`, `preferred_locale`; no `access_token`, since tokens have no per-client identity) as RFC 8291 `aes128gcm` for `standard` subscriptions and draft `aesgcm` otherwise, signs an ES256 VAPID token for the push service's origin, and POSTs it with a two-day `TTL`; a 404 or 410 deletes the subscription and a 429 or 5xx is retried. `GET /api/v1/instance/languages` is public and lists the ISO 639-1 codes with their English names (`Languages` in `@tstodon/core`). `PATCH /api/v1/accounts/update_credentials` also stores the bio, profile fields, and the `bot`/`discoverable` flags (`account_profiles`), which every account document reports; the credential document (`verify_credentials` and the update response) carries Mastodon's `source` — `privacy` and `quote_policy` from the account defaults, the raw bio and fields, `sensitive` and `language` from the account's posting defaults (`accounts.default_sensitive`/`default_language`), `follow_requests_count: 0` — and `source[privacy]`, `source[quote_policy]`, `source[sensitive]`, `source[language]` (nested JSON or `source[...]` form keys) change those defaults, so a post that omits the visibility, sensitivity, language, or quote policy uses them (`note` is the escaped paragraph form of the bio, `fields` drop blank entries and keep at most four (`InstanceLimits.account.maxProfileFields`), omitted fields keep their previous value); the document also reports `indexable`, `hide_collections`, and `noindex` (always `false`, since no HTML profile is served), `hide_collections` empties `GET /api/v1/accounts/:id/followers|following` for everyone but the account itself while set (`account_profiles.indexable`/`hide_collections`), and `update_credentials` accepts `indexable` and `hide_collections`; multipart `avatar`/`header` uploads are stored in the media bucket under `avatars/` and `headers/` (image types only, up to 5 MB) and reported as the account's `avatar`/`header`, `GET /api/v1/accounts?id[]=` (up to 40) and `GET /api/v1/statuses?id[]=` (up to 20) return the requested accounts or viewer-visible statuses in request order, leaving out unknown, suspended, or hidden ids (local and remote rows each load in one `json_each` query rather than one per id); `DELETE /api/v1/profile/avatar` and `/header` clear one image (dropping its object, and succeeding when none is set) and answer the credential account, and `locked` switches the account to manual follower approval (`setAccountLocked`). Directory lists local accounts. `GET /api/v1/preferences` reports `posting:default:visibility` from the account's stored default (the value an omitted visibility uses) and `false`/`null` for the posting flags this instance does not store; the `reading:*` keys are Mastodon's client-side defaults. Peers are distinct `remote_actors.domain` values. Under limited federation (a non-empty allow list) `GET /api/v1/instance/peers` and `/api/v1/instance/activity` require a user token, as in Mastodon. Activity aggregates weekly local status and registration counts. Trends tags/statuses are derived from recent public local notes, and trend tags carry the same seven-day history as a tag document (`following`/`featuring` reflect the viewer); search hashtags do too. Suggestions (`/api/v1/suggestions`, `/api/v2/suggestions`) are directory accounts the viewer has not followed, blocked, muted, or dismissed — `DELETE /api/v1/suggestions/:account_id` removes a local account from the viewer's suggestions for good (`suggestion_dismissals`; 404 for an unknown id, repeat calls succeed); `/api/v1/trends/links` ranks link cards extracted from recent public notes and pages the ranking with `limit` and `offset`, and prefers a cached preview (Open Graph title, description, and image from `link_cards`) when the link has been unfurled, falling back to the bare host; tags and links default to 10 results (max 20) and statuses to 20 (max 40), all three accept `offset`. `GET /api/v1/timelines/link?url=` lists the public local and remote statuses whose preview card was unfurled from a trending link (`statuses.card_url`/`remote_statuses.card_url`, set when the card is stored and backfilled from existing cards), paged like the tag timeline (20/40, id cursors), and answers 404 for a link that is not trending or that a moderator rejected. Moderators review trends under `/api/v1/admin/trends/{tags,links,statuses}` (tags carry `trendable`/`usable`/`requires_review`) and approve or reject a target with `POST .../:id/approve|reject` — for a link the id is its URL, for a tag the name; a rejected target leaves the public trends lists (including the tag history lists) while unreviewed targets keep trending, so review is a rejection decision (`trend_reviews`). Local and remote statuses carry a link preview (`card`): the first URL in the body (or remote `content`) is unfurled once, off the request path by the `ProcessLinkCard` queue job (transient failures — timeouts, 5xx, storage errors — are retried up to three times, while a refused or non-HTML link is settled) — a bounded fetch (3 s, 200 kB, refused for hosts the federation rules reject) parsed for Open Graph fields and cached in `link_cards` for a week (an older preview is refreshed the next time the link is posted or by the cron `RefreshLinkCards` job, a bounded batch of 20 per run, and a failed refresh keeps serving the stale card), with the result stored on the status row (`statuses.card_json`) or the remote row (`remote_statuses.card_json`); a failed fetch leaves `card: null` and never fails the post, and an edit or re-persist queues a refresh. v2 filters store keywords in `filters.keywords_json` so `POST`/`GET`/`PUT`/`DELETE` `/api/v2/filters/:id`, the `:id/keywords` list and create, and Mastodon's flat `GET`/`PUT`/`DELETE /api/v2/filters/keywords/:id` work (a keyword on another account's filter answers 404); a v1 read (`GET /api/v1/filters[/:id]`) still sees the first keyword as `phrase`, which also stands in as the v2 `title`, and a v1 `PUT /api/v1/filters/:id` replaces that first keyword; the last keyword cannot be removed, and a filter can be narrowed to specific statuses (`filter_statuses`): `POST /api/v2/filters/:id/statuses` takes one `status_id` and answers a FilterStatus (`{id, status_id}`, the same entry when the status is already there), `GET /api/v2/filters/:id/statuses` lists them, `GET`/`DELETE /api/v2/filters/statuses/:id` address one, and the v2 document — including the one embedded in `filtered` — reports them as `statuses`. The home, list, and direct timelines (`home` context), the public, tag, and account-status collections (`public`), and search results, notifications (`public` / `notifications`), and remote statuses on the public timeline (matched against the text of their stored HTML) carry Mastodon's `filtered` attribute (`{filter, keyword_matches, status_matches}`) when a filter whose context is `public` (search) or `notifications` matches a keyword whole-word/substring or the narrowed status; expired filters are ignored. The action itself is the client's job, exactly as in Mastodon 4.x — a matching status is never dropped server-side, only marked — and `filter_action` stores only `warn` and `hide`, reading an unknown value (`blur` belongs to API version 5) as `warn`. Admins read the reports filed against an account at `GET /api/v1/admin/reports` — newest first, paged by the same id cursors, filtered by `resolved` (true/false), `account_id`, and `target_account_id` — and `GET /api/v1/admin/reports/:id`; the document is Mastodon's `Admin::Report` (the reported statuses rendered, `rules` empty since configured rules carry no ids), where `PUT` changes the `category` and, for a `violation`, the configured rules it broke (`rule_ids[]`, the 1-based `INSTANCE_RULES` ids; anything else is 422), `assign_to_self`/`unassign` set `assigned_account`, and resolve sets `action_taken_at`/`action_taken_by_account` and `reopen` clears them (`reports.category`/`assigned_account_id`/`rule_ids_json`); `POST /api/v1/reports` accepts the same `rule_ids`; `POST /api/v1/reports` accepts the documented `category` (`spam`, `legal`, `violation`, `other`, 422 otherwise). Instance rules are read from the `INSTANCE_RULES` var. Custom emojis are read from the `CUSTOM_EMOJIS` var plus admin-managed rows; both surface on account/status/poll documents as the `emojis` array whenever their `:shortcode:` appears (inline `<img>` rendering inside `content` is not done). Admins (`requireAdmin`) manage rows under `/api/v1/admin/custom_emojis` (`GET`, `POST` multipart `shortcode` + `image`, `PATCH` `visible_in_picker`/`category` and optional replacement `image`, `DELETE`), with images stored in the media bucket under `emoji/`; a DB shortcode shadows a config one. Announcements come from the `ANNOUNCEMENTS` var plus runtime-authored rows (`announcements`) that admins manage under `/api/v1/admin/announcements` (`GET`/`POST`/`PUT`/`DELETE`, plus `POST /:id/publish|unpublish`); a stored announcement is public only while `published_at` is set and within `starts_at`/`ends_at`, and admin `text` is HTML-escaped and wrapped in a paragraph. Announcements are filtered to those live for the viewer; dismissals and reactions are per-viewer rows in `account_announcement_dismissals` / `account_announcement_reactions`, a reaction is accepted only when the announcement declares it or it is a configured custom emoji, and the announcement list requires authentication. Page sizes follow Mastodon's documented caps per family: status collections (`limit` 20 by default, max 40), account collections (followers, following, blocks, mutes, endorsements, suggestions, directory, follow requests, `favourited_by`/`reblogged_by`: 40 default, max 80), notifications and notification requests (40 default, max 80), and the admin lists (accounts, domain blocks: 100 default, max 200). Direct visibility is limited to the author and locally mentioned accounts (`status_mentions`); conversations group Direct threads by root status id, `DELETE /api/v1/conversations/:id` removes one until a newer status arrives in it (`conversation_hides`), and `POST .../:id/read` moves its read marker. A cached remote note records the local accounts it addresses (`remote_status_mentions`, from its `Mention` tags and `to`/`cc`, and its `inReplyTo` as `remote_statuses.in_reply_to_uri`): a remote direct or followers-only note opens (`GET /api/v1/statuses/:id`, also in `?id[]=` batches) for those accounts only, remote direct notes merge into their direct timeline (minus actors they block or mute, and blocked domains) and into `/api/v1/conversations`, where a remote reply joins the conversation of the direct note it answers — remote or local — the remote author is a participant (`r_…`), and read/remove work on a remote-rooted conversation; markers persist home/notifications read positions. Lists are per-account named member sets with optional `replies_policy` and a dedicated list timeline. A member is a local account or a remote actor the owner follows (accepted): remote members live in `account_list_remote_members`, keyed by the owner's `outbound_follows` row, so unfollowing, a `Reject`, or a `Move` drops them; adding a remote account that is not followed answers 422. The list timeline merges local members' statuses with remote members' notes and boosts under home's rules. A local note can mention remote accounts as `@user@domain` (cached actor first, else WebFinger; a handle on a suspended domain or one that does not resolve is dropped and the post goes ahead; `status_remote_mentions`), and a handle on this instance's domain is a local mention. Mentions render as `mentions` on the status and as `Mention` tags on the note, addressed as Mastodon does — `cc` on public, unlisted, and followers-only notes, `to` alone on a direct one — and the remote participants appear in the author's conversations. A note can answer a cached remote status the author may see (`in_reply_to_id` takes its id; a direct or followers-only one only when the author is addressed): the parent is kept by URI (`statuses.in_reply_to_uri`, since `in_reply_to_id` references local statuses), the status renders the remote `in_reply_to_id` and `in_reply_to_account_id`, a direct reply joins the remote-rooted conversation, and a public or unlisted reply also addresses the parent's author; every federated note — to a local or a remote parent — now carries `inReplyTo`. Remote statuses render `in_reply_to_id` and `in_reply_to_account_id` from their stored `inReplyTo` when the parent is stored here (a local status, or a cached remote one as `r_…`), and null otherwise. `GET /api/v1/statuses/:id/context` walks a thread across local and cached remote statuses, for a local or a remote id: ancestors through `in_reply_to_id` and reply URIs, descendants breadth-first by id including remote replies to local notes and local replies to remote ones (both indexed), each kept only when the viewer may see it and leaving out authors the viewer blocks or mutes (or who block the viewer), remote actors on domains the viewer blocks, and domains the instance limits or suspends; a forged `inReplyTo` loop ends at the first repeated status. Delivery follows the activity's addressing: followers when it names the public or the followers collection, plus each addressed remote actor's (shared) inbox, so a direct note (and its edit) reaches the remote accounts it mentions and no follower, and one with no remote mention is not queued; `GET /users/:username/statuses/:id` serves public and unlisted notes only, and `GET /users/:username/outbox` lists only boosts and the `Create` of public or unlisted notes. Inbox accepts signed Follow / Undo / Like / Announce / Create that target this instance. Local actors verify against the stored account key. Remote actors verify against a cached `RemoteActor` public key, fetching and persisting the actor document from `keyId` on a cache miss. Remote `Create` / `Announce` Notes are stored as `RemoteStatus` (with up to four attachments from the ActivityPub `attachment` array, stored as `remote_statuses.media_json`) and appear on the public timeline with their media attachments rendered. Remote Like / Announce of a local status increment that status's favourite and reblog counts and notify its author (`favourite` / `reblog`), a remote Follow notifies the target (`follow`, or `follow_request` when the account is locked), and a newly received remote `Create` notifies each local account its Note mentions (`mention`, from its `Mention` tags and `to`/`cc`, exact local actor URLs only; the remote status renders for the mentioned account whatever its visibility, while an `Announce` or a status fetched for other reasons notifies nobody): the sender is the actor's `r_…` account, rendered from the cached actor in the v1, grouped v2, single, and request documents and in push payloads. A redelivered activity notifies once (the stored Like/Announce/Follow row decides), and an `Undo` of the Like, Announce, or Follow — or a `Delete` of the mentioning note, accepted only from the note's author — withdraws the notification it caused; a recipient who blocks the actor, mutes its notifications, or blocks its domain gets nothing, and a later block or notification mute hides what already arrived (`notifications.from_actor_uri`; `from_account_id` has no foreign key so remote senders fit, and a purged local sender's notifications go by trigger). The recipient's notification policy applies with `for_not_following` always in effect (local accounts cannot follow remote ones here) and `for_not_followers` read from the remote follow; `for_private_mentions`, `for_new_accounts`, and `for_limited_accounts` are not applied to remote senders. Remote accounts can be blocked and muted through `/api/v1/accounts/:id/block|unblock|mute|unmute` with their `r_…` id (stored by actor URI), appear in `/api/v1/blocks` and `/api/v1/mutes`, and report `blocking`/`muting` in the relationship; and `GET /api/v1/statuses/:id/favourited_by` / `.../reblogged_by` list the accounts behind those counts — local accounts and the remote actors whose `Like`/`Announce` was stored, newest first, `limit` defaulting to 40 and capped at 80 (Mastodon's account-collection cap) — answering 404 when the status is one the requester may not see; both collections page by the engagement row id (`favourites.id`/`remote_favourites.id`/`remote_announces.id`, and the reblog status id for local boosts) and say so in a `Link` header whose `next`/`prev` cursors are those row ids, since the documents are accounts. `GET /api/v1/streaming` is a Durable Object WebSocket hub per account that carries its `user` stream: notifications, and write-time fan-out of home timeline entries (a queued `FanOutHome` job sends `update`, `status.update`, and `delete` to the local followers whose home timeline holds the entry). Public, hashtag, and list streams are not served. Media attachments carry alt text and a focal point: `GET /api/v1/media/:id` returns an attachment to its uploader (404 otherwise), `POST /api/v1/media` and `POST /api/v2/media` take `description` and `focus` with the file (validated as `PUT` does, 422 before anything is stored), `PUT /api/v1/media/:id` sets `description` and `focus`, `DELETE /api/v1/media/:id` removes an attachment and its object, and both are rejected (422) once the media is attached to a status. Status create and edit accept the same metadata inline as `media_attributes` (a JSON array, or `media_attributes[N][id|description|focus]` form fields), applied only to media attached to that status and owned by the author. Sign-up blocks are real too: `GET`/`POST`/`DELETE /api/v1/admin/canonical_email_blocks` (plus `POST .../test`) store the SHA-256 of the canonical mailbox — lowercased, local dots and `+tags` stripped — so a respelled address cannot re-register, and `GET`/`POST`/`DELETE /api/v1/admin/email_domain_blocks` (with Mastodon's five-day `history`, `uses` always 0 since sign-up attempts are not recorded) refuse new accounts from a domain; both only gate _new_ accounts, so existing users keep working (`canonical_email_blocks`/`email_domain_blocks`; a refused sign-up answers 403). Registration approval is real: with `REGISTRATION_APPROVAL` set, a newly provisioned local account is held as pending (`account_flags.pending`) — `approved: false` in the admin document and `registrations.approval_required: true` in `/api/v2/instance` — and unapproved accounts are unsearchable (Mastodon's `Account.searchable`), so they stay out of account search, the directory, suggestions, and trends while their own posts keep their visibility. An admin approves one (`POST /api/v1/admin/accounts/:id/approve`) or rejects it (`.../reject`, which answers the document and deletes the account). Admins read one account at `GET /api/v1/admin/accounts/:id` (404 when it does not exist) and list local accounts at `GET /api/v1/admin/accounts` — local active accounts by default, with Mastodon's filters (`remote`, `active`, `pending`, `disabled`, `silenced`, `suspended`, `sensitized`, `username`, `display_name`, `email`; `by_domain`/`ip`/`staff` match nothing this instance can hold) and `email` plus `suspended`/`silenced`/`limited` flags. Mastodon's moderation action endpoint (`POST /api/v1/admin/accounts/:id/action`, `type` of `none`/`sensitive`/`disable`/`silence`/`suspend`, 422 for anything else, `{}` on success, and resolving the `report_id` it names or every open report against the account when none is named) drives the same state as the per-action routes; `disable` (`account_flags.disabled`) blocks the login while the profile stays visible, and `POST .../enable` restores that login without lifting a silence or suspension. Both the admin account list and the admin domain block list page by Mastodon's `max_id`/`since_id`/`min_id` id cursors and set moderation with `POST /api/v1/admin/accounts/:id/silence|unsilence|suspend|unsuspend|enable` (`account_moderation`). A suspended account's authenticated requests answer 403 and `GET /api/v1/accounts/:id` answers 410; silenced and suspended authors are hidden from public and tag timelines, search, trends, and the directory (they remain visible on follower timelines). `POST /api/v1/admin/accounts/:id/sensitize|unsensitize` forces `sensitive` on the account's statuses while it has media (`account_flags`), and `DELETE /api/v1/admin/accounts/:id` purges the account: its bucket objects are removed first and every dependent row cascades.

Locked accounts collect pending follow requests from local followers (`follows.kind = 'Pending'`) and remote followers (`remote_follows.remote_request_kind = 'Queued'`). `GET /api/v1/follow_requests` lists both as account documents, most recent first. `POST /api/v1/follow_requests/:id/authorize` promotes the request to `Accepted`; for a remote follower it also delivers a signed `Accept` that references the original Follow activity to the follower's inbox. `POST /api/v1/follow_requests/:id/reject` deletes the pending request and, for a remote follower, delivers a signed `Reject`. Both endpoints return the requester `Relationship`; an unknown or non-pending id is `NotFound`. A `follow` or `follow_request` notification lives as long as its follow, as in Mastodon: triggers on `follows` and `remote_follows` delete it when the row is deleted (unfollow, withdrawn or rejected request, removed follower, block, `Undo(Follow)`), and delete the `follow_request` one when the request is authorized, which notifies nothing in its place.

Blocks and mutes are stored per viewer keyed by the target actor URI (`blocks`, `mutes`), with the local target account id recorded for local targets. `POST /api/v1/accounts/:id/block|unblock` and `.../mute|unmute` return the viewer `Relationship`; `mute` accepts `notifications` (default true) and `duration` seconds (0 or absent = no expiry). Following takes Mastodon's per-follow options — `reblogs` (a false follow keeps that account's boosts out of the home timeline), `notify` (every new status sends a `status` notification), and `languages[]` (the home timeline keeps only those languages from that account; statuses without a language still pass) — stored on the follow row (`follows.reblogs`/`notify`/`languages_json`) and reported as `showing_reblogs`, `notifying`, and `languages` on the relationship; following again updates them. A block first ends the follows between the two, as Mastodon's `BlockService` does (`blockAccountTarget` in `server/account-block.ts`, which the API, the CSV import and a move's carried blocks share): the blocker's follow or request of the target goes (an `Undo(Follow)` to a remote target), the target's follow or request of the blocker goes (a `Reject(Follow)` to a remote one), so the target also leaves the blocker's lists; a remote target is then sent the `Block`, and an unblock sends it the `Undo(Block)`. An inbound `Block` from a remote actor ends the follows with the local account the same way, without recording the block. Blocks and active mutes hide the target's notes from the viewer's home, list, and direct timelines, and — as in Mastodon — a block also hides the viewer's notes from the blocked account (the `blocked_by` direction). Notifications exclude senders the viewer blocks and senders the viewer muted with `notifications`; a mute with `notifications=false` still hides the timeline but keeps notifications. A mute expires when `expires_at` passes. Unlike cfwdon, tstodon applies the block to these timelines (cfwdon filters only mutes) and leaves public/tag timelines unfiltered. `GET /api/v1/blocks` and `GET /api/v1/mutes` list the viewer's targets as account documents, paged by the `max_id`/`since_id` row cursors of Mastodon's `paginate_by_max_id` (no `min_id`) and carrying a `Link` header whose `next` (`max_id`) and `prev` (`since_id`) cursors are the block/mute/endorsement row ids (the documents show account ids, so the header is the only way to page them, exactly as the API documents); `GET /api/v1/endorsements` and `GET /api/v1/follow_requests` page the same way (`blocks`/`mutes`/`endorsements` gained a time-ordered `id`); `GET /api/v1/accounts/:id/followers|following` page on the follow row id and carry the same `Link` header (the documents show account ids, so the header is where the `max_id`/`since_id` cursors come from). Per-viewer domain blocks (`account_domain_blocks`) are managed with `GET`/`POST`/`DELETE /api/v1/domain_blocks` (the domain is normalized and the instance's own domain is rejected); a blocked domain's remote accounts report `Relationship.domain_blocking` and its statuses are dropped from the viewer's public timeline. Admins block whole domains with `GET`/`POST`/`PUT`/`DELETE /api/v1/admin/domain_blocks` (`domain_blocks`, `severity` of `silence`/`suspend`/`noop`): `suspend` refuses WebFinger and actor fetches, answers inbound activities from that domain with 403, and skips outbound delivery to it, while both `silence` and `suspend` hide its remote statuses from public timelines. A block with `reject_media` also drops the domain's remote attachments: newly persisted notes keep no media and an existing block clears the stored `media_json` for that domain. `GET /api/v1/instance/domain_blocks` publishes the non-`noop` blocks as `{domain, digest, severity, comment}` (SHA-256 digest, with `domain` replaced by the digest when `obfuscate` is set and only the public comment exposed). `GET /api/v1/instance/activity` bins the last 12 weeks from Monday 00:00 UTC, reporting `week` as UNIX seconds with `statuses`, `logins` (always `0`), and `registrations`. Endorsements (featured accounts) store a local account id or a remote actor URI in `endorsements`; `POST /api/v1/accounts/:id/endorse|unendorse` returns the viewer `Relationship` with `endorsed`, and `GET /api/v1/endorsements` plus the public `GET /api/v1/accounts/:id/endorsements` list them as account documents. Lists carry an `exclusive` flag accepted on create and update. `POST /api/v1/accounts/:id/note` stores a private note about a target (`account_notes`), returned as `Relationship.note` only to its author; a blank comment clears it. `GET /api/v1/accounts/familiar_followers?id[]=...` returns, per requested account, up to three accounts the viewer follows that also follow it. `POST /api/v1/accounts/:id/remove_from_followers` deletes the follow from a local follower (leaving the viewer's own follow of that account intact) or drops a stored remote follower and delivers a signed `Reject` to it. Notifications honor per-account actions: `POST /api/v1/notifications/:id/dismiss` records a dismissal, `POST /api/v1/notifications/clear` moves a clear marker, and `GET /api/v1/notifications/unread_count` counts visible notifications newer than the notifications marker (excluding cleared, dismissed, blocked, and notification-muted senders). The list accepts `types[]`, `exclude_types[]`, `account_id`, `include_filtered` (which brings the policy-held notifications back into the list), and the `max_id`/`since_id`/`min_id` cursors (`min_id` pages upward, ascending; the grouped v2 list takes them too), setting Mastodon's `Link` header like `/api/v1/favourites` and `/api/v1/bookmarks` do, and `GET /api/v1/notifications/:id` returns a single notification with the same `filtered` attribute as the list (still addressable after it is dismissed, like Mastodon, and 404 for another account). The notification policy (`/api/v2/notifications/policy`, also settable with the legacy `filter_*` booleans) defaults to Mastodon's values (private mentions and limited accounts `filter`, everything else `accept`) and applies to local and remote senders alike, with the conditions of Mastodon's `NotifyService` (`NotificationPolicy.disposition`): every category but `for_not_followers` spares a sender the recipient follows, a follower of less than three days is no follower yet, an account first stored in the last thirty days is new, and a private mention is exempt when it answers a direct message in which the recipient mentioned the sender (`NotificationPolicy.answersRecipient`); `drop` skips creating a notification, `filter` holds it as a notification request — excluded from the list and unread count and listed by sender under `/api/v1/notifications/requests` (`limit` defaults to 40 and caps at 80, the newest request first, paged by `max_id`/`since_id`/`min_id` on the request's own id from `notification_request_groups` — one stable group per sender, created with the first held notification; the accept/dismiss endpoints still also take the sender account id), where each request carries the exact status that triggered it (`notification_requests.status_id`) — and accepting a sender merges their held notifications back, remembers them, and publishes a `notifications_merged` stream event, while dismissing discards them. The v2 instance document declares `api_versions: { mastodon: 2 }` for that 4.3-era surface. The grouped v2 endpoints fold a window of notifications into `notification_groups` (group key `{type}-{status_or_account}` for `favourite`/`reblog`/`follow`, `ungrouped-{id}` otherwise, restricted by `grouped_types[]`) with a shared `accounts`/`statuses` envelope, as Mastodon's `paginate_groups` and `NotificationGroup.from_notifications` (`NotificationGroup.fold`). `limit` counts groups, met reading away from the cursor: from the newest end, or from the oldest end for `min_id`, whose page still lists its groups newest first. A full page's range ends at the last group met; with fewer groups it spans the window. As Mastodon's `load_groups_data`, only `page_min_id` is bounded by the range's oldest end: `notifications_count`, `sample_account_ids` and `most_recent_notification_id` (`page_max_id`) take every notification of the group in the window up to the range's newest end. The list sends the `Link` header from the range (`max_id` of its oldest end as `next`, `min_id` of its newest end as `prev`). `GET /api/v2/notifications/:group_key`, its `/accounts`, and `/dismiss` read the group by key, as Mastodon's `by_group_key`, whatever page it falls on and regardless of `limit` and the list filters. A `{type}-{target}` key leaves out the notifications the policy holds (Mastodon gives them no group key); `ungrouped-{id}` names its notification held or not. Each read is bounded: show takes `notifications_count`, `most_recent_notification_id` and the latest time from one aggregate query (`summarizeNotificationGroup`), its sample senders from the group's 40 newest notifications, and carries only the sample accounts (404 when no available sender is among them); `/accounts` lists one sender per notification, newest first, paged by notification id (`limit` 40 by default, capped at 80, with a `Link` header), as `Api::V2::Notifications::AccountsController`; dismiss marks every notification of the key in one `INSERT ... SELECT` (`dismissNotificationGroup`), blocked, muted and unavailable senders included, and answers 200 whether or not anything matched, as Mastodon's `render_empty`. The v2 unread count counts groups.

### Placeholder

None: every route listed above is implemented.

`OutboxDeliveryWorkflow` retries signed inbox POSTs per remote target, one instance per activity. Cron enqueues `ProcessExpiredPolls`, and a delayed `AwaitPollEnd` job runs it when a poll ends; it marks expired polls and pushes `status.update` onto the author's `StreamHub`. Status creates and notifications also publish onto per-account hubs. `GET /api/v1/streaming` serves the `user`, `user:notification`, `direct`, `public` (`:local`, `:remote`, `:media`), `hashtag` (`:local`), and `list` streams over WebSocket: one socket subscribes with `?stream=` and `subscribe` / `unsubscribe` messages, each event is tagged with its stream. As in Mastodon 4.2 and later, every stream needs a user's token: a WebSocket upgrade or SSE request without one is `401 {"error": "Missing access token"}`, and only `/api/v1/streaming/health` answers without one. As in Mastodon's streaming server (4.5 and later), every stream but `user:notification` needs `read` or `read:statuses` (public and hashtag streams included), `user:notification` needs `read` or `read:notifications`, and `user` carries notifications only to a token that also has `read:notifications`. A refusal is the `{"error", "status": 401}` frame, on connect and on `subscribe`; the socket attachment keeps the two derived flags, not the scopes. A new direct note publishes a `conversation` event (the Conversation entity `GET /api/v1/conversations` renders for that account) to the `direct` stream of the author and each mentioned local account, from `publishLocalNote` and from a remote direct note's stored mentions (`server/conversation-stream.ts`); the `user` stream gets none. The home fan-out (`FanOutHome`) feeds `user` and `list`, `FanOutPublic` feeds `public` and `hashtag`, and a direct note feeds `direct`, each only to the hubs `stream_subscriptions` lists for that stream; both ask the timeline functions for the one entry, so a stream carries what its timeline holds for the viewer.

### Out of scope

<!-- derived-from #principles -->

- Workers AI / Vectorize search
- Mastodon admin APIs beyond custom emojis, announcements, local-account moderation, and domain blocks
- A generated upstream route inventory
- A first-party OAuth authorization server
- A first-party web UI

## Quality bar

<!-- constrained-by ../architecture/tstodon-architecture.md#discriminant-modeling -->
<!-- constrained-by ../getting-started/development.md#domain-changes -->

- Domain modules are `kind` discriminated unions with companion `schema` / `parse` / transitions. Domain code does not throw Zod or HTTP errors.
- Boundaries (HTTP bodies, D1 rows, queue payloads, JSON columns) parse with `schemaResult`. The only allowed TypeScript assertions are `as const` and `as const satisfies Type`; Oxlint's `consistent-type-assertions` (`assertionStyle: "never"`) and the `no-unsafe-*` rules for runtime code fail `pnpm lint` otherwise.
- PII and key material are `Sensitive<T>` from the schema that reads them (`Sensitive.schema(...)` in a row or body schema), so `JSON.stringify`, string coercion and `console.log` print `[REDACTED]`. `reveal()` is the only way out, and `packages/core/src/sensitive-reveal-sites.test.ts` lists every call outside tests: a new one fails the test until it is listed with its reason.
- Hono handlers map `Result` error `kind`s to status codes. Domain graphs such as follow `Pending | Accepted | None` stay out of middleware.
- Worker tests load D1 migrations and parse JSON responses with Zod. They do not use `json() as { id: string }`.

## Authentication

<!-- derived-from ../reference/configuration.md#local-development-authentication -->
<!-- constrained-by ../reference/configuration.md#authentication -->
<!-- dagayn: implemented-by packages/worker/server/auth.ts::authenticate -->

Protected API routes take an OAuth bearer token (`Authorization: Bearer …`) that this Worker issued through `/oauth/authorize` and `/oauth/token`. People sign in through Cloudflare Access (`Cf-Access-Jwt-Assertion`); `/auth/sign_in` shows that login and `/auth/sign_up` redirects there. Access (its own passkeys, or an IdP such as WorkOS) is the passkey boundary. This server does not register one. `authenticate` resolves the token, its scopes, and the account in one D1 query and checks the request against the scopes. Role is `{ kind: "Admin" }` when the linked Better Auth user's role includes `admin`, otherwise `{ kind: "User" }`. A non-empty `CF_ACCESS_ADMIN_GROUPS` sets or clears that role on every Access login. `ADMIN_USERNAMES` grants it only when the user row is first created. Worker tests seed users, accounts, and tokens with `packages/worker/test/auth-fixture.ts`. `requireAdmin` maps non-admin sessions to `kind: Forbidden`; a token without the needed scope is `kind: InsufficientScope`.

## Federation

<!-- constrained-by ../architecture/tstodon-architecture.md#http-routing -->

Public discovery and actor documents are unauthenticated. Inbox requests must carry a draft-cavage `Signature` (and matching `Digest`). Verification uses the local actor key when `actor` is on this instance, otherwise a cached remote actor key (fetched from `keyId` on miss). Missing, unverifiable, or blocked actor keys return `kind: InvalidSignature`. Unreachable key fetches return `kind: VerificationUnavailable`.

Outbound Create / Announce jobs enqueue `ExpandFollowers` on `OUTBOX_PROCESS_QUEUE`. The queue inserts a `Queued` `outbox_deliveries` row per remote inbox and starts one `OutboxDeliveryWorkflow` instance for the activity. The workflow posts to ten inboxes per step, maps each HTTP status onto `DeliveryAttemptOutcome`, and applies `OutboxDelivery.afterAttempt`. Each target that failed transiently is due again after `OutboxDelivery.nextDelayMs` (Sidekiq's backoff, or a longer `Retry-After`), up to 17 attempts; the instance sleeps until the next target is due and retries the due ones together. Targets on a domain marked unavailable (`DeliveryDomainHealth`) are recorded `Skipped`. Same-host inboxes are skipped. Inbound Create / Announce persist a `RemoteStatus` when the object is a Note attributed to the signing actor. Remote Like / Announce of a local status are stored separately from local account rows and counted on that status. Nested Undo of Like or Announce removes the remote row.

Remote accounts are exposed to the Mastodon API under a path-safe id: `r_` + base64url(actor URI) (`RemoteAccountId`). `GET /api/v1/accounts/:id` and the follow request authorize/reject endpoints decode it back to the actor URI, so remote targets no longer need percent-encoding in path segments.

## Next

<!-- derived-from #out-of-scope -->

- Defer Vectorize / Workers AI until local search cost is acceptable (still out of scope).
