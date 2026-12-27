// Generated from users.eff by the Effektive compiler. Do not edit.

import { Cause, Effect, Exit, Option, Schema } from "effect";
import {
  Name,
  StoreUnavailable,
  User,
  UserId,
  UserMissing,
  Users,
} from "./users-service.ts";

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

const Users$find = $hostCheck(Schema.Option(User), "Users.find");

const Users$find$error = $hostCheck(
  $checkedError(StoreUnavailable),
  "Users.find error",
);

const Users$save$error = $hostCheck(
  $checkedError(StoreUnavailable),
  "Users.save error",
);

const Users$all = $hostCheck(Schema.Array(User), "Users.all");

const Users$all$error = $hostCheck(
  $checkedError(StoreUnavailable),
  "Users.all error",
);

export const getUser = (id: UserId): Effect.Effect<
  User,
  StoreUnavailable | UserMissing,
  Users
> =>
  Effect.gen(function* () {
    return yield* Option.match(
      yield* Effect.mapError(
        Effect.map(Users.use(($s) => $s.find(id)), Users$find),
        Users$find$error,
      ),
      {
        onNone: () => Effect.fail(new UserMissing({ id })),
        onSome: (user) => Effect.succeed(user),
      },
    );
  });

export const rename = (id: UserId, name: Name): Effect.Effect<
  User,
  StoreUnavailable | UserMissing,
  Users
> =>
  Effect.gen(function* () {
    const user: User = yield* getUser(id);
    const renamed: User = { ...user, name };
    yield* Effect.mapError(
      Users.use(($s) => $s.save(renamed)),
      Users$save$error,
    );
    return renamed;
  });

export const displayName = (id: UserId): Effect.Effect<
  Name,
  StoreUnavailable,
  Users
> =>
  Effect.gen(function* () {
    return (yield* getUser(id)).name;
  }).pipe(
    Effect.catchTags({
      "users-service#UserMissing": (error) => Effect.succeed("Guest"),
    }),
  );

export const activeNames = (): Effect.Effect<
  ReadonlyArray<Name>,
  StoreUnavailable,
  Users
> =>
  Effect.gen(function* () {
    const users: ReadonlyArray<User> = yield* Effect.mapError(
      Effect.map(Users.use(($s) => $s.all()), Users$all),
      Users$all$error,
    );
    const active: ReadonlyArray<User> = users.filter((user) => user.active);
    return active.map((user) => user.name);
  });
//# sourceMappingURL=users.ts.map
