import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { channels } from "./chat";
import { organizations } from "./tenancy";

/**
 * A call (ADR 0298): people and agents talking in a channel or DM, at most one live call per channel. The media goes
 * between the apps and the voice service; core keeps who is in it, when it last heard someone, and what it posted.
 */
export const calls = pgTable(
  "calls",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid()
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    state: text().$type<"live" | "ended">().notNull().default("live"),
    startedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    startedByAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
    endReason: text().$type<"empty" | "idle" | "service" | "deleted" | "stale">(),
    /** Last time someone spoke or said they are still there: the idle end reads it. */
    lastActivityAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** An agent was in it at some point: only then is there a transcript and a recap. */
    hadAgent: boolean().notNull().default(false),
    recapMessageId: uuid(),
  },
  (t) => [
    uniqueIndex("calls_one_live").on(t.channelId).where(sql`${t.state} = 'live'`),
    index().on(t.orgId, t.state),
    unique().on(t.orgId, t.id),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    check("calls_state", sql`${t.state} in ('live', 'ended')`),
    check("calls_end_reason", sql`${t.endReason} in ('empty', 'idle', 'service', 'deleted', 'stale')`),
  ],
);

/** Who was asked into a call and where they are in it: a person (`userId`) or an agent (`agentId`). */
export const callParticipants = pgTable(
  "call_participants",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid()
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    kind: text().$type<"person" | "agent">().notNull(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid().references(() => agents.id, { onDelete: "cascade" }),
    state: text().$type<"ringing" | "joining" | "in" | "left" | "declined" | "missed">().notNull(),
    /** Agents only: `capped` once the workspace's voice time for the month is used up (it still listens). */
    voice: text().$type<"on" | "capped">(),
    invitedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    joinedAt: timestamp({ withTimezone: true }),
    leftAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("call_participants_person").on(t.callId, t.userId).where(sql`${t.kind} = 'person'`),
    uniqueIndex("call_participants_agent").on(t.callId, t.agentId).where(sql`${t.kind} = 'agent'`),
    check(
      "call_participants_who",
      sql`(${t.kind} = 'person') = (${t.userId} is not null) and (${t.kind} = 'agent') = (${t.agentId} is not null)`,
    ),
    check("call_participants_kind", sql`${t.kind} in ('person', 'agent')`),
    check("call_participants_state", sql`${t.state} in ('ringing', 'joining', 'in', 'left', 'declined', 'missed')`),
    check("call_participants_voice", sql`${t.voice} in ('on', 'capped')`),
  ],
);

/**
 * What was said in a call, one row per finished phrase, as the voice service heard it. Only calls with an agent have
 * them. `speaker` is `u:<userId>` or `a:<agentId>`; the start time makes a resent phrase a no-op.
 */
export const callUtterances = pgTable(
  "call_utterances",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid()
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    speaker: text().notNull(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    startMs: integer().notNull(),
    endMs: integer().notNull(),
    text: text().notNull(),
    lang: text(),
  },
  (t) => [unique().on(t.callId, t.speaker, t.startMs), index().on(t.callId, t.startMs)],
);
