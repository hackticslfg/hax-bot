import { index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { channels } from "./chat";
import { organizations } from "./tenancy";

/**
 * A workspace's Nifty bot (ADR 0269): a Nifty member the workspace controls, its token sealed with the workspace's
 * key, and the webhook Nifty calls when someone comments. One bot per workspace; its mentions land in one channel,
 * one thread per Nifty task, posted as an integration app (`meta.app.id` = this row's id).
 */
export const niftyInstalls = pgTable(
  "nifty_installs",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .unique()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid()
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    /** The bot member's token (a personal access token), sealed. */
    tokenCiphertext: text().notNull(),
    tokenWrappedDataKey: text().notNull(),
    tokenKekId: text().notNull(),
    botMemberId: text().notNull(),
    botName: text().notNull(),
    webhookId: text().notNull(),
    /** The secret Nifty returned once when the webhook was made, sealed. */
    webhookSecretCiphertext: text().notNull(),
    webhookWrappedDataKey: text().notNull(),
    webhookKekId: text().notNull(),
    /** `active`, or `broken` once Nifty refused the token (401): a person connects it again. */
    status: text().$type<"active" | "broken">().notNull().default("active"),
    /** Why the last reply didn't reach Nifty (`http_<status>`), null when it did. */
    lastError: text(),
    installedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  // An agent's message looks up the install that reads its channel (the reply's outbox row).
  (t) => [index().on(t.channelId)],
);

/** A Nifty task and the thread its mentions go to. */
export const niftyTaskLinks = pgTable(
  "nifty_task_links",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    installId: uuid()
      .notNull()
      .references(() => niftyInstalls.id, { onDelete: "cascade" }),
    niftyTaskId: text().notNull(),
    /** The thread's first message (no foreign key: `messages` is partitioned). */
    threadRootId: uuid().notNull(),
    lastSeenMessageId: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.installId, t.niftyTaskId] }), index().on(t.threadRootId)],
);

/**
 * Every webhook delivery once (`X-Webhook-Delivery-Id`, the same on Nifty's retries), and what came of it.
 * ponytail: rows are kept until the install goes; a daily sweep of old rows when the table grows.
 */
export const niftyDeliveries = pgTable(
  "nifty_deliveries",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    installId: uuid()
      .notNull()
      .references(() => niftyInstalls.id, { onDelete: "cascade" }),
    deliveryId: text().notNull(),
    /** sha256 of the raw body. */
    payloadHash: text().notNull(),
    /** `received`, `posted`, or `ignored:<why>`. */
    status: text().notNull().default("received"),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.installId, t.deliveryId] })],
);
