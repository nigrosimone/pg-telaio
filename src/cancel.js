"use strict";

// What an AbortSignal does to a query. The caller is told at once, always. The query is another
// matter: Postgres cancels whatever a connection is running, not one query of it, so a cancel sent
// for a pipelined query can kill the one of somebody else. Only a query that has the connection for
// itself is stopped on the server, and the others are not sent if they are still waiting.

/**
 * Runs `work` and rejects with the signal's reason as soon as it aborts, whatever `work` is doing.
 * What `work` gives after that is ignored, so it can just stop.
 *
 * @param {AbortSignal} signal
 * @param {() => Promise<any>} work
 * @returns {Promise<any>}
 */
function abortable(signal, work) {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(signal.reason);
            return;
        }
        const onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        // a signal can live longer than its queries, and would keep every one of them
        const done = () => signal.removeEventListener("abort", onAbort);
        work().then(resolve, reject).finally(done);
    });
}

/**
 * Asks Postgres to stop what `client` is running. The request goes on a connection of its own, and
 * pg opens it as any other, TLS and unix sockets included: only the first message is another one.
 * The server closes it with no answer, so there is no result to look at.
 *
 * @param {new (config: object) => any} Client
 * @param {object} config the pool's connection config
 * @param {any} client the client to stop
 */
function requestCancel(Client, config, client) {
    const { connection } = client;
    // pg-native has no connection to speak the protocol on: there the query goes to its end
    if (!connection || typeof connection.cancel !== "function") {
        return;
    }
    const messenger = new Client(config);
    messenger.connection.startup = () => messenger.connection.cancel(client.processID, client.secretKey);
    messenger.on("error", () => {});
    messenger.connect().catch(() => {});
}

/**
 * What `pool.query()` does, for a query that can be stopped: a client is checked out, and when the
 * signal aborts the query is cancelled on the server.
 *
 * @param {any} pool
 * @param {(client: any) => void} cancel
 * @param {object} config a pg query config
 * @param {AbortSignal} signal
 * @returns {Promise<any>}
 */
async function queryAlone(pool, cancel, config, signal) {
    const client = await pool.connect();
    if (signal.aborted) {
        client.release();
        return undefined;
    }
    /** @type {any} */
    let broken;
    const onError = (/** @type {any} */ err) => {
        broken = err;
    };
    const onAbort = () => {
        // the cancel can arrive when the query is over, so nobody else gets this connection
        broken = true;
        cancel(client);
    };
    // a connection that dies with no listener takes the process down
    client.on("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
        return await client.query(config);
    } catch (err) {
        // as pool.query() does, a connection that gave an error is not used again
        broken = err;
        throw err;
    } finally {
        signal.removeEventListener("abort", onAbort);
        client.removeListener("error", onError);
        client.release(broken);
    }
}

module.exports = { abortable, requestCancel, queryAlone };
