// Generated from log.eff by the Effektive compiler. Do not edit.

import { Cause, Context, Effect, Exit, Option, Schema } from "effect";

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
  const is = Schema.is(schema);
  const decode = Schema.decodeUnknownExit(Schema.toType(schema));
  return (value: T): T => {
    const fields = adapt(value);
    if (is(fields)) {
      if (fields === null || typeof fields !== "object") return fields as T;
      const decoded = decode(fields);
      return $freeze(Exit.isSuccess(decoded) ? decoded.value : fields) as T;
    }
    const exit = decode(fields);
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    const issue = failure instanceof Error
      ? failure.message.replace(/\s*\n\s*/g, " ")
      : "unknown issue";
    throw new TypeError(
      `host value of ${label} does not match its type: ${issue}`,
    );
  };
};

export const Message = Schema.String;
export type Message = typeof Message.Type;

export class ConsoleUnavailable
  extends Schema.TaggedError<ConsoleUnavailable>()(
    "log#ConsoleUnavailable",
    { message: Schema.String },
  ) {}

export class Console extends Context.Service<Console, {
  readonly print: (a: Message) => Effect.Effect<void, ConsoleUnavailable>;
}>()("log#Console") {}

const Console$print$error = $hostCheck(
  ConsoleUnavailable,
  "Console.print error",
);

export const log = (message: Message): Effect.Effect<
  void,
  ConsoleUnavailable,
  Console
> =>
  Effect.mapError(Console.use(($s) => $s.print(message)), Console$print$error);
//# sourceMappingURL=log.ts.map
