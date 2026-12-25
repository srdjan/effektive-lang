// @light-fp adapter
import { Effect } from "effect";
import {
  type Cents,
  Gateway,
  type GatewayDown,
  type OrderId,
  type Paid,
} from "./contracts.ts";

export const payWithRetry = (
  order: OrderId,
  cents: Cents,
): Effect.Effect<Paid, GatewayDown, Gateway> =>
  Effect.gen(function* () {
    const gateway = yield* Gateway;
    return yield* Effect.retry(gateway.charge(order, cents), { times: 3 });
  });
