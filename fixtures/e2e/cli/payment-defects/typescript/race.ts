// @light-fp adapter
import { Effect } from "effect";
import {
  BackupGateway,
  type Cents,
  Gateway,
  type GatewayDown,
  type OrderId,
  type Paid,
} from "./contracts.ts";

export const payFastest = (
  order: OrderId,
  cents: Cents,
): Effect.Effect<Paid, GatewayDown, BackupGateway | Gateway> =>
  Effect.gen(function* () {
    const gateway = yield* Gateway;
    const backup = yield* BackupGateway;
    return yield* Effect.raceAll([
      gateway.charge(order, cents),
      backup.charge(order, cents),
    ]);
  });
