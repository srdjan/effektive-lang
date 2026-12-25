// @light-fp adapter
import { Effect } from "effect";
import {
  type Cents,
  Gateway,
  type GatewayDown,
  type OrderId,
  type Paid,
} from "./contracts.ts";

export const pay = (
  order: OrderId,
  cents: Cents,
): Effect.Effect<Paid, GatewayDown> =>
  Effect.gen(function* () {
    const gateway = yield* Gateway;
    return yield* gateway.charge(order, cents);
  });
