// @light-fp adapter
// Twins for the end-to-end scenarios. The catalog twin is a loopback HTTP
// server: the real HTTP code of integration_driver.ts calls it. The store
// fault plan wraps the connection of the real SQLite driver, so each statement
// that is not a fault still reaches the real database.
import { Effect, Stream } from "effect";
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
      events.push({
        call,
        request: `${request.method} ${url.pathname}${url.search}`,
        status,
      });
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

/** The kind of one SQL statement, from its first word. */
export type StatementKind =
  | "begin"
  | "commit"
  | "rollback"
  | "read"
  | "write";

export interface StoreEvent {
  readonly call: number;
  readonly phase: StatementKind;
  /**
   * `fault-before`: the statement never reached SQLite. `fault-after`: the real
   * statement ran, then the call failed. `error`: the real statement failed.
   */
  readonly result: "ok" | "fault-before" | "fault-after" | "error";
}

/**
 * The numbered write or commit statement fails with a retryable error. At
 * `before` the statement does not reach SQLite. At `after` the real statement
 * runs and takes effect, then the call fails.
 */
export interface StoreFault {
  readonly phase: "write" | "commit";
  /** The number of the statement among the statements of the same kind, from 1. */
  readonly n: number;
  readonly position: "before" | "after";
}

const kindOf = (sql: string): StatementKind => {
  const word = sql.trimStart().split(/\s/, 1)[0]?.toLowerCase();
  return word === "begin" || word === "commit" || word === "rollback"
    ? word
    : word === "select"
    ? "read"
    : "write";
};

const busy = () =>
  new SqlError({
    reason: new ConnectionError({ cause: "busy", operation: "write" }),
  });

/**
 * Wraps a connection. Each of its six methods logs each statement with its
 * kind and result, and applies the fault plan. Every statement that is not a
 * fault runs on the real connection.
 */
export function faultStoreConnection(
  faults: readonly StoreFault[],
  events: StoreEvent[],
) {
  let calls = 0;
  const counts: Partial<Record<StatementKind, number>> = {};
  return (connection: SqlConnection.Connection): SqlConnection.Connection => {
    const track = <A>(
      sql: string,
      run: () => Effect.Effect<A, SqlError>,
    ): Effect.Effect<A, SqlError> =>
      Effect.suspend(() => {
        const phase = kindOf(sql);
        const call = ++calls;
        const n = counts[phase] = (counts[phase] ?? 0) + 1;
        const fault = faults.find((entry) =>
          entry.phase === phase && entry.n === n
        );
        const log = (result: StoreEvent["result"]) =>
          Effect.sync(() => events.push({ call, phase, result }));
        if (fault?.position === "before") {
          return log("fault-before").pipe(Effect.andThen(Effect.fail(busy())));
        }
        return run().pipe(
          Effect.tapError(() => log("error")),
          Effect.flatMap((value) =>
            fault === undefined
              ? log("ok").pipe(Effect.as(value))
              : log("fault-after").pipe(Effect.andThen(Effect.fail(busy())))
          ),
        );
      });
    const execute: SqlConnection.Connection["execute"] = (
      sql,
      params,
      transformRows,
    ) => track(sql, () => connection.execute(sql, params, transformRows));
    return {
      execute,
      executeRaw: (sql, params) =>
        track(sql, () => connection.executeRaw(sql, params)),
      executeUnprepared: (sql, params, transformRows) =>
        track(
          sql,
          () => connection.executeUnprepared(sql, params, transformRows),
        ),
      executeValues: (sql, params) =>
        track(sql, () => connection.executeValues(sql, params)),
      executeValuesUnprepared: (sql, params) =>
        track(sql, () => connection.executeValuesUnprepared(sql, params)),
      // The real stream is one execute, so a stream goes through the wrapped execute.
      executeStream: (sql, params, transformRows) =>
        Stream.fromEffect(execute(sql, params, transformRows)).pipe(
          Stream.flatMap(Stream.fromIterable),
        ),
    };
  };
}
