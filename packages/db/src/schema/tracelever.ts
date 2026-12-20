import { index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./tenancy";

/** One receipt per TraceLever event, with any notifications that still need to publish. */
export const traceleverEvents = pgTable(
  "tracelever_events",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    eventId: text().notNull(),
    clientId: text().notNull(),
    integration: text().notNull(),
    state: text().notNull(),
    observedAt: timestamp({ withTimezone: true }),
    pendingEvents: jsonb().$type<[string, { type: string; [key: string]: unknown }][]>().notNull().default([]),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("tracelever_events_org_event").on(t.orgId, t.eventId),
    index("tracelever_events_integration_time_idx").on(t.orgId, t.clientId, t.integration, t.observedAt),
  ],
);
