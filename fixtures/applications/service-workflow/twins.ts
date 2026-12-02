// @light-fp adapter
// Twins for the end-to-end scenarios. The catalog twin is a loopback HTTP
// server: the real HTTP code of integration_driver.ts calls it. The store
// fault plan wraps the connection of the real SQLite driver, so each statement
// that is not a fault still reaches the real database.
import { Effect } from "effect";
import type * as SqlConnection from "effect/sql/SqlConnection";
import { ConnectionError, SqlError } from "effect/sql/SqlError";

/** The catalog answers this status for the numbered call instead of a price. */
export interface CatalogFault {
  readonly call: number;
  readonly status: number;
}

export interface CatalogEvent {
  readonly call: number;
  readonly request: string;
  readonly status: number;
}

const PRICES: Readonly<Record<string, number>> = { book: 12, pen: 3 };

/** A stateful catalog: a fixed price list, a numbered call log, and a fault plan. */
export function startCatalogTwin(faults: readonly CatalogFault[]) {
  const events: CatalogEvent[] = [];
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (request) => {
      const url = new URL(request.url);
      const sku = url.searchParams.get("sku") ?? "";
      const call = events.length + 1;
      const price = PRICES[sku];
      const fault = faults.find((entry) => entry.call === call);
      const status = fault !== undefined
        ? fault.status
        : price === undefined
        ? 404
        : 200;
      events.push({ call, request: `GET ${url.pathname}?sku=${sku}`, status });
      return status === 200
        ? Response.json({ price })
        : new Response(null, { status });
    },
  );
  return {
    url: `http://127.0.0.1:${server.addr.port}/`,
    events,
    shutdown: () => server.shutdown(),
  };
}

export interface StoreEvent {
  readonly call: number;
  readonly phase: "begin" | "write" | "commit" | "rollback";
  readonly result: "ok" | "fault";
}

/**
 * Wraps a connection. The numbered write statements in `faults` fail with a
 * retryable error before they reach SQLite. Every other statement runs on the
 * real connection. The log holds each statement and its result.
 */
export function faultStoreConnection(
  faults: readonly number[],
  events: StoreEvent[],
) {
  let calls = 0;
  let writes = 0;
  return (connection: SqlConnection.Connection): SqlConnection.Connection => {
    const execute: SqlConnection.Connection["execute"] = (
      sql,
      params,
      transformRows,
    ) => {
      const command = sql.toUpperCase();
      const phase = command === "BEGIN" || command === "COMMIT" ||
          command === "ROLLBACK"
        ? command.toLowerCase() as "begin" | "commit" | "rollback"
        : "write";
      const call = ++calls;
      if (phase === "write" && faults.includes(++writes)) {
        events.push({ call, phase, result: "fault" });
        return Effect.fail(
          new SqlError({
            reason: new ConnectionError({ cause: "busy", operation: "write" }),
          }),
        );
      }
      return connection.execute(sql, params, transformRows).pipe(
        Effect.tap(() =>
          Effect.sync(() => events.push({ call, phase, result: "ok" }))
        ),
        Effect.tapError(() =>
          Effect.sync(() => events.push({ call, phase, result: "fault" }))
        ),
      );
    };
    return {
      ...connection,
      execute,
      executeRaw: (sql, params) => execute(sql, params, undefined),
      executeUnprepared: execute,
    };
  };
}
