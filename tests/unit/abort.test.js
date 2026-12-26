// abortSignal() over fakes: what is sent, what is not, and who gets the connection after. Whether
// Postgres really stops is in tests/integration/abort.test.js.

const test = require("node:test");
const assert = require("node:assert");
const { getEventListeners } = require("node:events");

const { createSql, sql: builder } = require("../../src/index.js");

const turn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A pool and its Client, both fake. A query stays open until the test calls `answer(text)`, and
 * what goes on is written in `sent`, `cancelled` and `released`.
 *
 * @param {{ connect?: () => Promise<void> }} [script]
 */
function fakes(script = {}) {
    const log = { sent: [], cancelled: [], released: [], clients: [] };
    const open = new Map();
    class Client {
        constructor() {
            this.processID = 100 + log.clients.length;
            this.secretKey = 7;
            this.listeners = 0;
            this.connection = {
                cancel: (pid, key) => log.cancelled.push([pid, key]),
                startup: () => assert.fail("startup")
            };
            log.clients.push(this);
        }

        on() {
            this.listeners++;
        }

        removeListener() {
            this.listeners--;
        }

        async connect() {
            await script.connect?.();
        }

        query(config) {
            log.sent.push(config.text);
            return new Promise((resolve, reject) => open.set(config.text, { resolve, reject }));
        }

        async end() {}
    }
    const pool = {
        options: {},
        Client,
        query: async (config) => log.sent.push("pool.query " + config.text),
        connect: async () => {
            const client = new Client();
            client.release = (broken) => log.released.push(broken);
            return client;
        }
    };
    /** @param {string} text @param {any} [error] */
    const answer = async (text, error) => {
        const { resolve, reject } = open.get(text);
        if (error) reject(error);
        else resolve({ rows: [text] });
        await turn();
    };
    return { pool, log, answer };
}

test("a signal that aborted already: nothing is sent, on any way", async () => {
    const { pool, log } = fakes();
    const sql = createSql(pool, { prepare: false });
    const reason = new Error("gone");
    for (const tag of [sql, sql.direct]) {
        await assert.rejects(tag`select 1`.abortSignal(AbortSignal.abort(reason)), (err) => err === reason);
    }
    assert.deepStrictEqual([log.sent, log.clients.length], [[], 0]);
    await sql.close();
});

test("a query waiting for a place is not sent, and its place goes to the next", async () => {
    const { pool, log, answer } = fakes();
    const sql = createSql(pool, { prepare: false, pipeline: 1, maxPipeline: 1, stallMillis: false });
    const first = sql`first`.then((r) => r.rows);
    await turn();
    const controller = new AbortController();
    const gone = assert.rejects(sql`gone`.abortSignal(controller.signal), { name: "AbortError" });
    await turn(); // in the queue before the next one
    const next = sql`next`.then((r) => r.rows);
    await turn();
    controller.abort();
    await gone; // before the first one answers
    assert.deepStrictEqual(log.sent, ["first"]);

    await answer("first");
    assert.deepStrictEqual(log.sent, ["first", "next"]);
    await answer("next");
    assert.deepStrictEqual([await first, await next], [["first"], ["next"]]);
    await sql.close();
});

test("a query waiting for the connection to open is not sent", async () => {
    let opened;
    const { pool, log } = fakes({ connect: () => new Promise((resolve) => (opened = resolve)) });
    const sql = createSql(pool, { prepare: false, pipeline: 1 });
    const controller = new AbortController();
    // a reason that reads as a dead connection must not make this one dead
    const gone = assert.rejects(sql`gone`.abortSignal(controller.signal), /Connection terminated/);
    await turn();
    controller.abort(new Error("Connection terminated by the user"));
    await gone;
    opened();
    await turn();
    sql`next`.then(() => {});
    await turn();
    assert.deepStrictEqual([log.sent, log.clients.length], [["next"], 1]);
});

test("sent on a pipelined connection: the caller is free, nothing is cancelled, the reply still counts", async () => {
    const { pool, log, answer } = fakes();
    const sql = createSql(pool, { prepare: false, pipeline: 1, maxPipeline: 1, stallMillis: false });
    const controller = new AbortController();
    const gone = assert.rejects(sql`slow`.abortSignal(controller.signal), { name: "AbortError" });
    await turn();
    controller.abort();
    await gone;
    const next = sql`next`.then((r) => r.rows);
    await turn();
    // the connection is still busy with a query nobody waits for
    assert.deepStrictEqual([log.sent, log.cancelled], [["slow"], []]);
    await answer("slow");
    await answer("next");
    assert.deepStrictEqual(await next, ["next"]);
    await sql.close();
});

test("direct: the query is cancelled by its own connection's keys, and the connection is not used again", async () => {
    const { pool, log, answer } = fakes();
    // the message that opens a connection is the cancel: startup() is replaced before connect()
    const connect = pool.Client.prototype.connect;
    pool.Client.prototype.connect = async function () {
        await connect.call(this);
        this.connection.startup();
    };
    const sql = createSql(pool, { prepare: false });
    const controller = new AbortController();
    const gone = assert.rejects(sql.direct`slow`.abortSignal(controller.signal), { name: "AbortError" });
    await turn();
    controller.abort();
    await gone;
    await turn();
    assert.deepStrictEqual([log.sent, log.cancelled, log.released], [["slow"], [[100, 7]], []]);
    // the query was faster than the cancel: the connection goes away all the same
    await answer("slow");
    assert.deepStrictEqual(log.released, [true]);
    assert.strictEqual(log.clients[0].listeners, 0);
});

test("direct: aborted while the pool has no client free, the client goes back unused", async () => {
    const { pool, log } = fakes();
    let free;
    const { connect } = pool;
    pool.connect = async () => {
        await new Promise((resolve) => (free = resolve));
        return connect();
    };
    const sql = createSql(pool, { prepare: false });
    const controller = new AbortController();
    const gone = assert.rejects(sql.direct`gone`.abortSignal(controller.signal), { name: "AbortError" });
    await turn();
    controller.abort();
    await gone;
    free();
    await turn();
    assert.deepStrictEqual([log.sent, log.cancelled, log.released], [[], [], [undefined]]);
});

test("a query that ends leaves nothing on the signal, and its connection goes back", async () => {
    const { pool, log, answer } = fakes();
    const sql = createSql(pool, { prepare: false });
    const { signal } = new AbortController();
    const good = sql.direct`good`.abortSignal(signal).then((r) => r.rows);
    const bad = assert.rejects(sql.direct`bad`.abortSignal(signal), /syntax/);
    const piped = sql`piped`.abortSignal(signal).then((r) => r.rows);
    await turn();
    assert.ok(getEventListeners(signal, "abort").length >= 3);
    const failure = new Error("syntax error");
    await answer("good");
    await answer("bad", failure);
    await answer("piped");
    assert.deepStrictEqual([await good, await piped], [["good"], ["piped"]]);
    await bad;
    assert.strictEqual(getEventListeners(signal, "abort").length, 0);
    assert.deepStrictEqual([log.released, log.cancelled], [[undefined, failure], []]);
    await sql.close();
});

test("pg-native, that has no connection to cancel on: the caller is free and nothing breaks", async () => {
    const { pool, log, answer } = fakes();
    const { connect } = pool;
    pool.connect = async () => Object.assign(await connect(), { connection: undefined });
    const sql = createSql(pool, { prepare: false });
    const controller = new AbortController();
    const gone = assert.rejects(sql.direct`slow`.abortSignal(controller.signal), { name: "AbortError" });
    await turn();
    controller.abort();
    await gone;
    await answer("slow");
    assert.deepStrictEqual([log.clients.length, log.released], [1, [true]]);
});

test("a pool that only has query() still gives the caller up", async () => {
    const sql = createSql({ options: {}, query: () => new Promise(() => {}) }, { pipeline: false });
    const controller = new AbortController();
    // not AbortSignal.timeout(): its timer does not keep node alive, and here nothing else does
    setTimeout(() => controller.abort(), 5);
    await assert.rejects(sql`select 1`.abortSignal(controller.signal), { name: "AbortError" });
});

test("where it can not work it says so", async () => {
    const { signal } = new AbortController();
    const sql = createSql({ options: {}, query: async () => ({ rows: [] }) }, { pipeline: false });
    assert.throws(() => builder`select 1`.abortSignal(signal), /only builds/);
    assert.throws(() => sql.build`select 1`.abortSignal(signal), /only builds/);
    // req.signal on a server that does not have it
    assert.throws(() => sql`select 1`.abortSignal(undefined), /takes an AbortSignal/);
    const ran = sql`select 1`;
    await ran;
    assert.throws(() => ran.abortSignal(signal), /already ran/);
});
