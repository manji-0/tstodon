import { type SQL, sql } from "drizzle-orm";

/**
 * SQL conditions for whether a viewer must not see statuses of the remote
 * actor a column names, so a timeline query leaves them out before its
 * `LIMIT`. `viewerId` is `''` for an anonymous viewer. A
 * hostname without its port is matched, so a block on `peer.test` covers
 * `peer.test:8792` too. The viewer's own block and an instance rule both name
 * either the account domain (`remote_actors.host`) or the actor URI's host
 * (`uri_host`), as `RemoteActor.onAnyHost`. The viewer's block names that
 * exact host, as Mastodon's `domain_blocking?`; an instance rule also covers
 * its subdomains, each host following its most specific rule. An admin's
 * silence or suspension of a single actor hides it like its domain's.
 *
 * The rules are read for the row's actor (`remote_actor_rules`), not listed:
 * a list holds every actor of every blocked domain, whatever the page shows.
 * An instance that blocks no domain skips them after one read.
 */
const hiddenActorSql =
  (severities: SQL, moderations: SQL) =>
  (actorUri: SQL, viewerId: string): SQL =>
    sql`(
  EXISTS (
    SELECT 1 FROM remote_actors hidden_actor
    CROSS JOIN account_domain_blocks hidden_domain
      ON hidden_domain.account_id = ${viewerId}
        AND hidden_domain.domain IN (hidden_actor.host, hidden_actor.uri_host)
    WHERE hidden_actor.actor_uri = ${actorUri}
  )
  OR (EXISTS (SELECT 1 FROM domain_blocks) AND EXISTS (
    SELECT 1 FROM remote_actor_rules hidden_rule
    WHERE hidden_rule.actor_uri = ${actorUri} AND hidden_rule.severity IN (${severities})
  ))
  OR ${actorUri} IN (SELECT actor_uri FROM remote_actor_moderation WHERE moderation IN (${moderations}))
)`;

/** On a domain the viewer blocks or the instance silences or suspends: public surfaces. */
export const domainRestrictedActorSql = hiddenActorSql(
  sql`'silence', 'suspend'`,
  sql`'Silenced', 'Suspended'`,
);

/** On a domain the viewer blocks or the instance suspends: followers still see silenced ones. */
export const domainSuspendedActorSql = hiddenActorSql(sql`'suspend'`, sql`'Suspended'`);
