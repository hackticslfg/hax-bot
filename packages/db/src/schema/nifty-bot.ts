import { boolean, index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { organizations } from "./tenancy";

/**
 * A Nifty member seat bound to one haxbot agent (v4.0 spec §3). Nifty's public v3 API has no bot principal, so each
 * agent answers as its own seat; an `is_default_fallback` seat routes by `@handle` when seats are capped.
 * `allowedProjectIds` is default deny: a Nifty project is dropped until a person allows it here.
 */
export const agentNiftyBindings = pgTable(
  "agent_nifty_bindings",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    niftyTeamId: text().notNull(),
    niftyMemberId: text().notNull(),
    niftyEmail: text(),
    tokenCiphertext: text().notNull(),
    wrappedDataKey: text(),
    kekId: text(),
    isDefaultFallback: boolean().notNull().default(false),
    allowedProjectIds: text().array().notNull().default([]),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_nifty_bindings_seat_idx").on(t.orgId, t.niftyTeamId, t.niftyMemberId),
    index("agent_nifty_bindings_agent_idx").on(t.orgId, t.agentId),
  ],
);

/** The Nifty items an agent received, with the latest delivery time. */
export const niftyItems = pgTable(
  "nifty_items",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    // ponytail: notices use the member's DM. Populate this when Nifty items have dedicated threads.
    threadId: uuid(),
    teamId: text().notNull(),
    kind: text().notNull(),
    targetId: text().notNull(),
    projectId: text(),
    lastEventAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("nifty_items_target_idx").on(t.orgId, t.agentId, t.teamId, t.kind, t.targetId)],
);

/** `message.updated` is the full resource with no diff: this is what stops an edit storm waking an agent twice. */
export const niftyHandledMentions = pgTable(
  "nifty_handled_mentions",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    niftyTeamId: text().notNull(),
    niftyMessageId: text().notNull(),
    niftyMemberId: text().notNull(),
    runId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "nifty_handled_mentions_pk",
      columns: [t.orgId, t.niftyTeamId, t.niftyMessageId, t.niftyMemberId],
    }),
  ],
);
