"use strict";

// Integration: abortSignal() against a real Postgres. A query alone on its connection is stopped
// on the server, a pipelined one is not, and neither may touch the query of somebody else. The
// suite skips itself when the database is not reachable.

const test = require("node:test");
const assert = require("node:assert");
const { Pool } = require("pg");
const { createSql } = require("../../src/index");
const { URL, openPool } = require("./helpers");

const wait = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("abort", async (t) => {
    const pool = await openPool();
    if (pool === null) {
        console.log("abort.test: no database at " + URL + ", skipping the suite");
        t.skip("database unreachable");
        return;
    }

    /** How many queries with this mark Postgres is running. */
    const running = async (/** @type {string} */ mark) => {
        const { rows } = await pool.query(
            "select count(*)::int as n from pg_stat_activity where state = 'active' and pid <> pg_backend_pid() and query like $1",
            ["%" + mark + "%"]
        );
        return rows[0].n;
    };

    /** Fails if Postgres is still at it after a second. */
    const stopped = async (/** @type {string} */ mark) => {
        for (let i = 0; i < 20; i++) {
            if ((await running(mark)) === 0) return;
            await wait(50);
        }
        assert.fail(mark + " is still running");
    };

    try {
        await t.test("direct: the query stops on the server", async () => {
            const sql = createSql(pool);
            const controller = new AbortController();
            const gone = assert.rejects(
                sql.direct`select pg_sleep(20) /* abort-direct */`.abortSignal(controller.signal),
                (err) => err === controller.signal.reason
            );
            await wait(150);
            assert.strictEqual(await running("abort-direct"), 1);
            controller.abort();
            await gone;
            await stopped("abort-direct");
            assert.strictEqual((await sql.direct`select 1 as one`).rows[0].one, 1);
            await sql.close();
        });

        await t.test("a timeout is a signal too", async () => {
            const sql = createSql(pool, { pipeline: false });
            await assert.rejects(sql`select pg_sleep(20) /* abort-timeout */`.abortSignal(AbortSignal.timeout(100)), {
                name: "TimeoutError"
            });
            await stopped("abort-timeout");
        });

        await t.test("over TLS as well", async (t) => {
            if ((await pool.query("show ssl")).rows[0].ssl !== "on") {
                t.skip("this server has no TLS");
                return;
            }
            const secure = new Pool({ connectionString: URL, ssl: { rejectUnauthorized: false } });
            const sql = createSql(secure, { pipeline: false });
            const { rows } = await sql`select ssl from pg_stat_ssl where pid = pg_backend_pid()`;
            assert.strictEqual(rows[0].ssl, true);
            await assert.rejects(sql`select pg_sleep(20) /* abort-tls */`.abortSignal(AbortSignal.timeout(100)));
            await stopped("abort-tls");
            await secure.end();
        });

        await t.test("pipelined: the query of somebody else on the same connection is not touched", async () => {
            const sql = createSql(pool, { pipeline: 1, stallMillis: false });
            await sql`select 1`;
            const controller = new AbortController();
            const gone = assert.rejects(sql`select pg_sleep(0.3)`.abortSignal(controller.signal), {
                name: "AbortError"
            });
            const other = sql`select pg_sleep(0.3), 'other' as who`.then((r) => r.rows[0].who);
            await wait(100);
            const started = Date.now();
            controller.abort();
            await gone;
            assert.ok(Date.now() - started < 100, "the caller waited for the query");
            assert.strictEqual(await other, "other");
            await sql.close();
        });

        await t.test("the pipelined connections are stalled: the query rides the pool and can be stopped", async () => {
            const sql = createSql(pool, { pipeline: 1, stallMillis: 20 });
            const slow = sql`select pg_sleep(1)`.then(() => "done");
            await wait(150);
            await assert.rejects(sql`select pg_sleep(20) /* abort-overflow */`.abortSignal(AbortSignal.timeout(100)), {
                name: "TimeoutError"
            });
            await stopped("abort-overflow");
            assert.strictEqual(await slow, "done");
            await sql.close();
        });

        await t.test("a cancel that comes late does not hit who has the connection next", async () => {
            // one connection, and the abort falls around the end of the query
            const single = new Pool({ connectionString: URL, max: 1 });
            const sql = createSql(single, { pipeline: false });
            const seen = { finished: 0, aborted: 0 };
            for (let i = 0; i < 120; i++) {
                await sql`select pg_sleep(0.005)`.abortSignal(AbortSignal.timeout(3 + (i % 6))).then(
                    () => seen.finished++,
                    () => seen.aborted++
                );
                await single.query("select pg_sleep(0.001)");
            }
            assert.ok(seen.aborted > 0 && seen.finished > 0, JSON.stringify(seen));
            await single.end();
        });

        await t.test("the connection dies during a query with a signal: an error, not a crash", async () => {
            const sql = createSql(pool, { pipeline: false });
            const { signal } = new AbortController();
            /** @type {any} */
            let client;
            pool.once("acquire", (acquired) => (client = acquired));
            const dies = assert.rejects(
                sql`select pg_sleep(1) /* abort-killed */`.abortSignal(signal),
                /Connection terminated/
            );
            await wait(150);
            // cut with no word from the server, as a network does: here the client emits 'error'
            client.connection.stream.destroy();
            await dies;
            assert.strictEqual((await sql`select 1 as one`).rows[0].one, 1);
        });
    } finally {
        await pool.end();
    }
});
