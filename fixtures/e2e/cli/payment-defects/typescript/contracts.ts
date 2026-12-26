// @light-fp adapter
import { Context, type Effect, Schema } from "effect";

export const Cents = Schema.Int.pipe(Schema.brand("Cents"));
export type Cents = typeof Cents.Type;
export const OrderId = Schema.String.pipe(Schema.brand("OrderId"));
export type OrderId = typeof OrderId.Type;
export const TrackingId = Schema.String.pipe(Schema.brand("TrackingId"));
export type TrackingId = typeof TrackingId.Type;

export class Unpaid
  extends Schema.TaggedClass<Unpaid>()("Unpaid", { id: OrderId }) {}
export class Paid
  extends Schema.TaggedClass<Paid>()("Paid", { id: OrderId, cents: Cents }) {}
export class Shipped extends Schema.TaggedClass<Shipped>()("Shipped", {
  id: OrderId,
  tracking: TrackingId,
}) {}

export class GatewayDown
  extends Schema.TaggedError<GatewayDown>()("GatewayDown", {
    order: OrderId,
  }) {}

interface PaymentGateway {
  readonly fee: (order: OrderId) => Effect.Effect<Cents, GatewayDown>;
  readonly charge: (
    order: OrderId,
    cents: Cents,
  ) => Effect.Effect<Paid, GatewayDown>;
}
export class Gateway
  extends Context.Service<Gateway, PaymentGateway>()("Gateway") {}
export class BackupGateway
  extends Context.Service<BackupGateway, PaymentGateway>()("BackupGateway") {}

export class LedgerDown extends Schema.TaggedError<LedgerDown>()("LedgerDown", {
  order: OrderId,
}) {}
export class MailDown extends Schema.TaggedError<MailDown>()("MailDown", {
  order: OrderId,
}) {}

export class Ledger extends Context.Service<Ledger, {
  readonly save: (order: Paid) => Effect.Effect<void, LedgerDown>;
}>()("Ledger") {}
export class Mail extends Context.Service<Mail, {
  readonly send: (order: OrderId) => Effect.Effect<void, MailDown>;
}>()("Mail") {}
