// Generated from pay.eff by the Effektive compiler. Do not edit.

import { Cause, Context, Effect, Exit, Option, Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

const $freeze = <T>(value: T): T => {
  if (value === null || typeof value !== "object") return value;
  const seen = new globalThis.WeakMap<object, unknown>();
  const visit = (item: unknown): unknown => {
    if (item === null || typeof item !== "object") return item;
    const prior = seen.get(item);
    if (prior !== undefined) return prior;
    if (globalThis.Array.isArray(item)) {
      const copy: unknown[] = [];
      seen.set(item, copy);
      for (let i = 0; i < item.length; i++) copy[i] = visit(item[i]);
      return globalThis.Object.freeze(copy);
    }
    if (Option.isOption(item)) {
      if (!Option.isSome(item)) return item;
      return globalThis.Object.freeze(Option.some(visit(item.value)));
    }
    const proto: unknown = globalThis.Object.getPrototypeOf(item);
    if (proto !== globalThis.Object.prototype && proto !== null) {
      return item;
    }
    const copy: object = globalThis.Object.create(proto);
    seen.set(item, copy);
    for (const key of globalThis.Object.keys(item)) {
      globalThis.Object.defineProperty(copy, key, {
        value: visit(globalThis.Reflect.get(item, key)),
        enumerable: true,
      });
    }
    return globalThis.Object.freeze(copy);
  };
  return visit(value) as T;
};

const $hostCheck = <T>(
  schema: Schema.Top & { readonly Type: T },
  label: string,
  adapt: (value: unknown) => unknown = (value) => value,
) => {
  const decode = Schema.decodeUnknownExit(Schema.toType(schema));
  return (value: T): T => {
    const exit = decode(adapt(value));
    if (Exit.isSuccess(exit)) return $freeze(exit.value) as T;
    const failure = Cause.squash(exit.cause);
    const issue = failure instanceof Error
      ? failure.message.replace(/\s*\n\s*/g, " ")
      : "unknown issue";
    throw new TypeError(
      `host value of ${label} does not match its type: ${issue}`,
    );
  };
};

const $checkedError = <
  S extends Schema.Top & {
    readonly Type: object;
    readonly identifier: string;
    readonly fields: Schema.Struct.Fields;
  },
>(error: S) => {
  const decode = Schema.decodeUnknownExit(
    Schema.toType(Schema.Struct(error.fields)),
  );
  return error.check(Schema.makeFilter((value: S["Type"]) => {
    const supplied: unknown = globalThis.Reflect.get(value, $suppliedFields);
    const names = globalThis.Object.keys(error.fields).filter((key) =>
      globalThis.Object.hasOwn(value, key) &&
      (key === "_tag" || !(supplied instanceof globalThis.Set) ||
        supplied.has(key))
    );
    // The copy has no prototype: an absent field is not read from `Error`.
    const own: object = globalThis.Object.assign(
      globalThis.Object.create(null),
      globalThis.Object.fromEntries(
        names.map((key) => [key, globalThis.Reflect.get(value, key)]),
      ),
    );
    const exit = decode(own);
    if (Exit.isSuccess(exit)) return true;
    const failure = Cause.squash(exit.cause);
    return Schema.isSchemaError(failure) ? failure.issue : false;
  }, { identifier: error.identifier }));
};

const $suppliedFields = globalThis.Symbol.for("effektive/source-fields");

export const Cents = $Int;
export type Cents = typeof Cents.Type;

export const ChargeId = Schema.String;
export type ChargeId = typeof ChargeId.Type;

export const OrderId = Schema.String;
export type OrderId = typeof OrderId.Type;

export const Order = Schema.Struct({
  id: OrderId,
  totalCents: $Int,
  status: Schema.Literals(["pending", "paid"]),
});
export type Order = typeof Order.Type;

export class OrderNotFound extends Schema.TaggedError<OrderNotFound>()(
  "pay#OrderNotFound",
  { id: OrderId },
) {}

export class PaymentDeclined extends Schema.TaggedError<PaymentDeclined>()(
  "pay#PaymentDeclined",
  { reason: Schema.String },
) {}

export class Orders extends Context.Service<Orders, {
  readonly find: (a: OrderId) => Effect.Effect<Option.Option<Order>>;
  readonly save: (a: Order) => Effect.Effect<void>;
}>()("pay#Orders") {}

export class Payments extends Context.Service<Payments, {
  readonly charge: (a: OrderId, b: Cents) => Effect.Effect<
    ChargeId,
    PaymentDeclined
  >;
}>()("pay#Payments") {}

const Orders$find = $hostCheck(Schema.Option(Order), "Orders.find");

const Payments$charge = $hostCheck(ChargeId, "Payments.charge");

const Payments$charge$error = $hostCheck(
  $checkedError(PaymentDeclined),
  "Payments.charge error",
);

const findOrder = (id: OrderId) =>
  Effect.gen(function* () {
    return yield* Option.match(
      yield* Effect.map(Orders.use(($s) => $s.find(id)), Orders$find),
      {
        onNone: () => Effect.fail(new OrderNotFound({ id })),
        onSome: (order) => Effect.succeed(order),
      },
    );
  });

const chargeOrder = (order: Order) =>
  Effect.gen(function* () {
    yield* Effect.retry(
      Effect.suspend(() =>
        Effect.mapError(
          Effect.map(
            Payments.use(($s) => $s.charge(order.id, order.totalCents)),
            Payments$charge,
          ),
          Payments$charge$error,
        )
      ),
      { times: 2 },
    );
    return order;
  });

const markPaid = (order: Order) => ({ ...order, status: "paid" as const });

const saveOrder = (order: Order) =>
  Effect.gen(function* () {
    yield* Orders.use(($s) => $s.save(order));
    return order;
  });

export const pay = (id: OrderId): Effect.Effect<
  Order,
  OrderNotFound | PaymentDeclined,
  Orders | Payments
> =>
  Effect.gen(function* () {
    const order: Order = yield* findOrder(id);
    const charged: Order = yield* chargeOrder(order);
    const paid: Order = markPaid(charged);
    return yield* saveOrder(paid);
  });
//# sourceMappingURL=pay.ts.map
