import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { rowsOf, sql } from "../src";
import { migrateInSteps, migrationsFolder } from "../src/client";
import { createTestDatabase, runMigration } from "./pglite";

const migrations = readMigrationFiles({ migrationsFolder });
/** 0215 adds channel_kind's `task`, and 0229 uses it: a server from before 0215 meets both in one update. */
const beforeTask = migrations.findIndex((m) => m.sql.some((s) => s.includes("ADD VALUE 'task'")));
/** The migration that builds the outbox's indexes, and so must not hold the queue's writes while it does. */
const beforeBusy = migrations.findIndex((m) => m.sql.some((s) => s.includes('"outbox_created_idx"')));
/** The indexes it builds concurrently. */
const BUSY = "array['outbox_created_idx', 'outbox_run_jobs_idx', 'agent_run_steps_tool_calls_idx']::regclass[]";

/** Why Postgres refuses the pending migrations as Drizzle's own migrate runs them: all in one transaction. */
const refusal = (db: Parameters<typeof migrate>[0]) =>
  migrate(db, { migrationsFolder }).then(
    () => "",
    (e: Error & { cause?: Error }) => e.cause?.message ?? e.message,
  );

test("a database several versions behind migrates in one go, enum values added and used on the way", async () => {
  expect(beforeTask).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  try {
    await migrateInSteps(db, migrationsFolder, beforeTask);
    expect(await refusal(db)).toContain('unsafe use of new value "task"');
    await migrateInSteps(db, migrationsFolder);
    const { rows } = await pg.query<{ n: number }>("select count(*)::int as n from drizzle.__drizzle_migrations");
    expect(rows[0]?.n).toBe(migrations.length);
  } finally {
    await pg.close();
  }
}, 180_000);

test("an index of a busy table is built in no transaction, and again when a build left it invalid", async () => {
  expect(beforeBusy).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  const state = async () => {
    const { rows } = await pg.query(
      `select (select count(*)::int from drizzle.__drizzle_migrations) as applied,
              (select count(*)::int from pg_index where indexrelid = any (${BUSY}) and indisvalid) as valid`,
    );
    return rows[0];
  };
  try {
    await migrateInSteps(db, migrationsFolder, beforeBusy);
    expect(await refusal(db)).toContain("CONCURRENTLY cannot run inside a transaction block");
    await migrateInSteps(db, migrationsFolder, beforeBusy + 1);
    expect(await state()).toEqual({ applied: beforeBusy + 1, valid: 3 });
    // Builds that were cut short: their indexes are there, invalid, and the migration unrecorded.
    await pg.exec(
      `update pg_index set indisvalid = false where indexrelid = any (${BUSY});
       delete from drizzle.__drizzle_migrations where created_at = ${migrations[beforeBusy]?.folderMillis}`,
    );
    await migrateInSteps(db, migrationsFolder);
    expect(await state()).toEqual({ applied: migrations.length, valid: 3 });
  } finally {
    await pg.close();
  }
}, 180_000);

test("the run and lane indexes build concurrently, and again over a build that was cut short", async () => {
  const at = migrations.findIndex((m) => m.sql.some((s) => s.includes('"outbox_pending_kind_idx"')));
  expect(at).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  const valid = async () => {
    const { rows } = await pg.query<{ n: number }>(
      `select count(*)::int as n from pg_index
        where indexrelid = any (array['audit_log_run_action_idx', 'outbox_pending_kind_idx']::regclass[]) and indisvalid`,
    );
    return rows[0]?.n;
  };
  try {
    await migrateInSteps(db, migrationsFolder, at);
    expect(await refusal(db)).toContain("CONCURRENTLY cannot run inside a transaction block");
    await migrateInSteps(db, migrationsFolder, at + 1);
    expect(await valid()).toBe(2);
    await pg.exec(
      `update pg_index set indisvalid = false
         where indexrelid = any (array['audit_log_run_action_idx', 'outbox_pending_kind_idx']::regclass[]);
       delete from drizzle.__drizzle_migrations where created_at = ${migrations[at]?.folderMillis}`,
    );
    await migrateInSteps(db, migrationsFolder);
    expect(await valid()).toBe(2);
  } finally {
    await pg.close();
  }
}, 180_000);

test("the open jobs' key index: one built by hand is kept, one a cut-short build left invalid is built again", async () => {
  const { db, close } = await createTestDatabase();
  const index = async () =>
    rowsOf<{ oid: number; valid: boolean }>(
      await db.execute(
        sql`select indexrelid::int as oid, indisvalid as valid from pg_index where indexrelid = 'outbox_open_dedupe2_idx'::regclass`,
      ),
    )[0];
  try {
    const built = await index();
    expect(built?.valid).toBe(true);
    await runMigration(db, "outbox_open_dedupe");
    expect(await index()).toEqual(built);

    await db.execute(
      sql`update pg_index set indisvalid = false where indexrelid = 'outbox_open_dedupe2_idx'::regclass`,
    );
    await runMigration(db, "outbox_open_dedupe");
    expect(await index()).toMatchObject({ valid: true });
    expect((await index())?.oid).not.toBe(built?.oid);
    const left = await db.execute(sql`select 1 from pg_class where relname = 'outbox_open_dedupe_idx'`);
    expect(rowsOf(left)).toHaveLength(0);
  } finally {
    await close();
  }
});

test("TraceLever 0455 renames existing duplicate digests and retains all rows", async () => {
  const before = migrations.findIndex((migration) =>
    migration.sql.some((statement) => statement.includes('CREATE TABLE "tracelever_events"')),
  );
  expect(before).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  const orgId = crypto.randomUUID();
  const title = "TraceLever failing integrations";
  try {
    await migrateInSteps(db, migrationsFolder, before);
    await pg.query("insert into organizations (id, name) values ($1, 'TraceLever migration fixture')", [orgId]);
    const { rows: existing } = await pg.query<{ id: string; number: number }>(
      `insert into issues (id, org_id, number, title, status, created_by_type, created_by_id)
         select gen_random_uuid(), $1, n, $2, stage::issue_status, 'person', 'fixture'
         from (values (1, 'todo'), (2, 'in_progress'), (3, 'done')) as seed(n, stage)
         returning id, number`,
      [orgId, title],
    );
    await migrateInSteps(db, migrationsFolder, before + 1);
    const after = () =>
      pg.query("select id, number, title, status from issues where org_id = $1 order by number", [orgId]);
    const expected = [
      { ...existing[0], title, status: "todo" },
      { ...existing[1], title: `${title} (duplicate 2)`, status: "in_progress" },
      { ...existing[2], title, status: "done" },
    ];
    expect((await after()).rows).toEqual(expected);
    await pg.query(
      `update issues set source = '{"type":"webhook","provider":"tracelever"}'::jsonb
      where org_id = $1 and number = 1`,
      [orgId],
    );
    await migrateInSteps(db, migrationsFolder);
    expect((await after()).rows).toEqual(expected);
    const managed = await pg.query(
      `select number, source from issues
      where org_id = $1 and title = $2 and channel_id is null and not restricted
        and status not in ('done', 'canceled')`,
      [orgId, title],
    );
    expect(managed.rows).toEqual([{ number: 1, source: { type: "webhook", provider: "tracelever" } }]);
  } finally {
    await pg.close();
  }
}, 180_000);
