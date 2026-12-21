import { pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./tenancy";

/** One row per TraceLever event: delivery retries, so this is the dedupe (POA-42 §2). */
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
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("tracelever_events_org_event").on(t.orgId, t.eventId)],
);
