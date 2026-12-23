// Proves the claim on a real PostgreSQL server, using many independent connections.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import pg from "pg";
import {
  CLAIM_SQL,
  OFFER_STATE_SQL,
  RESET_SQL,
  SCHEMA_SQL,
  SEND_OFFERS_SQL,
} from "../lib/sql.ts";

const connectionString =
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
const PATIENTS = 20;
const ROUNDS = 100;
const SCHEMA = `claim_test_${process.pid}`;

type Offer = { token: string; slot_id: number; patient_id: number };
let admin: pg.Client;
let rivals: pg.Client[] = [];
let rivalPids: number[] = [];

async function connect() {
  const client = new pg.Client({ connectionString });
  await client.connect();
  await client.query(`SET search_path TO ${SCHEMA}`);
  return client;
}

before(async () => {
  admin = new pg.Client({ connectionString });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  await admin.query(`SET search_path TO ${SCHEMA}`);
  await admin.query(SCHEMA_SQL);
  rivals = await Promise.all(Array.from({ length: PATIENTS }, connect));
  rivalPids = await Promise.all(
    rivals.map(async (c) => (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid),
  );
  assert.equal(new Set(rivalPids).size, PATIENTS, "each rival has its own server process");
  const { rows } = await admin.query("SELECT version()");
  console.log(rows[0].version);
});

after(async () => {
  await Promise.all(rivals.map((c) => c.end()));
  await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
  await admin.end();
});

beforeEach(async () => {
  await admin.query(RESET_SQL);
});

/** A fresh slot offered to PATIENTS synthetic patients. */
async function newRace(): Promise<Offer[]> {
  await admin.query("TRUNCATE offers, slots, patients");
  await admin.query(
    `INSERT INTO patients (id, name, phone, category)
     SELECT n, 'Patient ' || n, '(202) 555-01' || lpad(n::text, 2, '0'), 'Cleaning'
     FROM generate_series(1, ${PATIENTS}) n`,
  );
  const { rows } = await admin.query(SEND_OFFERS_SQL, ["2030-01-15", "14:30", "Cleaning"]);
  assert.equal(rows.length, PATIENTS);
  return rows;
}

/** Holds the slot's row lock until every rival is queued behind it, then lets go. */
async function releaseTogether<T>(slotId: number, start: () => Promise<T>[]): Promise<T[]> {
  await admin.query("BEGIN");
  await admin.query("SELECT 1 FROM slots WHERE id = $1 FOR UPDATE", [slotId]);
  const pending = Promise.all(start());
  pending.catch(() => {}); // reported by the await below
  const deadline = Date.now() + 10_000;
  for (;;) {
    // pg_stat_activity is cached per transaction, so drop the snapshot each time.
    await admin.query("SELECT pg_stat_clear_snapshot()");
    const { rows } = await admin.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE pid = ANY($1) AND wait_event_type = 'Lock'`,
      [rivalPids],
    );
    if (rows[0].n === PATIENTS) break;
    if (Date.now() > deadline) {
      await admin.query("ROLLBACK");
      assert.fail(`only ${rows[0].n} of ${PATIENTS} rivals were waiting`);
    }
  }
  await admin.query("COMMIT");
  return pending;
}

async function assertOneWinner(offers: Offer[], results: pg.QueryResult[]) {
  const winners = results.flatMap((r) => r.rows);
  assert.equal(winners.length, 1, "exactly one claim returns a row");
  const slot = await admin.query("SELECT claimed_by FROM slots WHERE id = $1", [offers[0].slot_id]);
  assert.equal(slot.rows[0].claimed_by, winners[0].id);
  const paused = await admin.query("SELECT id FROM patients WHERE status = 'paused'");
  assert.deepEqual(paused.rows, [{ id: winners[0].id }], "only the winner is paused");
}

test(`${ROUNDS} rounds: ${PATIENTS} connections claim freely, one wins`, async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const offers = await newRace();
    const results = await Promise.all(
      rivals.map((c, i) => c.query(CLAIM_SQL, [offers[i].token])),
    );
    await assertOneWinner(offers, results);
  }
});

test(`${ROUNDS} rounds: ${PATIENTS} connections confirmed waiting on the same row, one wins`, async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const offers = await newRace();
    const results = await releaseTogether(offers[0].slot_id, () =>
      rivals.map((c, i) => c.query(CLAIM_SQL, [offers[i].token])),
    );
    await assertOneWinner(offers, results);
  }
});

test("control: without the claimed_by IS NULL condition the same race overbooks", async () => {
  const offers = await newRace();
  const unsafe = CLAIM_SQL.replace("AND s.claimed_by IS NULL", "");
  assert.notEqual(unsafe, CLAIM_SQL);
  const results = await releaseTogether(offers[0].slot_id, () =>
    rivals.map((c, i) => c.query(unsafe, [offers[i].token])),
  );
  assert.equal(results.flatMap((r) => r.rows).length, PATIENTS);
});

test("offers go only to waiting patients in the chosen category", async () => {
  await admin.query("UPDATE patients SET status = 'paused' WHERE id = 2");
  const { rows } = await admin.query(SEND_OFFERS_SQL, ["2030-01-15", "14:30", "Cleaning"]);
  assert.deepEqual(rows.map((r) => r.patient_id), [1, 4]);
  assert.equal(new Set(rows.map((r) => r.token)).size, 2);
});

test("a double tap by one patient books once; others see the slot as taken", async () => {
  const { rows } = await admin.query(SEND_OFFERS_SQL, ["2030-01-15", "14:30", "Cleaning"]);
  const taps = await Promise.all(rivals.slice(0, 2).map((c) => c.query(CLAIM_SQL, [rows[0].token])));
  assert.equal(taps.flatMap((r) => r.rows).length, 1);
  const late = await rivals[2].query(CLAIM_SQL, [rows[1].token]);
  assert.equal(late.rows.length, 0);
  const states: string[] = [];
  for (const o of rows) states.push((await admin.query(OFFER_STATE_SQL, [o.token])).rows[0].state);
  assert.deepEqual(states, ["confirmed", "taken", "taken"]);
});

test("an unknown link claims nothing", async () => {
  const { rows } = await admin.query(CLAIM_SQL, ["not-a-real-token"]);
  assert.equal(rows.length, 0);
});
