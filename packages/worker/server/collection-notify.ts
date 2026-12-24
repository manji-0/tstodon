import { and, eq, or } from "drizzle-orm";
import { literal, qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import type { Collection, RemoteCollection } from "@tstodon/domain";
import { ok, type Result } from "neverthrow";
import { type RepositoryError, runD1 } from "./d1";
import { notifyAccount } from "./notify";
import { RemoteAccountId } from "./remote-account-id";

/**
 * `added_to_collection` for a local account a collection now features
 * (`LocalNotificationWorker` with the item as the activity), from the owner.
 */
export const notifyAddedToCollection = (
  env: Env,
  collection: Collection | RemoteCollection,
  itemId: string,
  accountId: string,
): Promise<Result<void, RepositoryError>> =>
  notifyAccount(env, {
    accountId,
    fromAccountId: collection.accountId,
    ...(collection.kind === "RemoteCollection" ? { fromActorUri: collection.actorUri } : {}),
    kind: "added_to_collection",
    collectionItemId: itemId,
  });

/**
 * `collection_update` for each local account the collection features and
 * that accepted (`NotifyOfCollectionUpdateService`), from its owner. As
 * `LocalNotificationWorker` does for an update, the account's earlier
 * `collection_update` about the collection is replaced.
 */
export const notifyCollectionUpdate = async (
  env: Env,
  collection: Collection | RemoteCollection,
): Promise<Result<void, RepositoryError>> => {
  const about =
    collection.kind === "RemoteCollection"
      ? { fromActorUri: collection.actorUri, remoteCollectionId: collection.id }
      : { collectionId: collection.id };
  const members = collection.items.filter(
    (item) => item.state === "accepted" && RemoteAccountId.decode(item.accountId).isErr(),
  );
  for (const item of members) {
    const cleared = await runD1(() =>
      d1PrepareTyped(
        env.DB,
        qb
          .delete(t.notifications)
          .where(
            and(
              eq(t.notifications.accountId, item.accountId),
              eq(t.notifications.kind, literal("collection_update")),
              or(
                eq(t.notifications.collectionId, collection.id),
                eq(t.notifications.remoteCollectionId, collection.id),
              ),
            ),
          ),
      ).run(),
    );
    if (cleared.isErr()) {
      return cleared.map(() => undefined);
    }
    const notified = await notifyAccount(env, {
      accountId: item.accountId,
      fromAccountId: collection.accountId,
      kind: "collection_update",
      ...about,
    });
    if (notified.isErr()) {
      return notified;
    }
  }
  return ok(undefined);
};
