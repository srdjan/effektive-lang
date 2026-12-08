import { Effect, Option } from "effect";
import {
  checked,
  nullable,
  option,
  Source,
  Stop,
  withVoid,
} from "./fallback.ts";

async function observe(run: typeof option | typeof nullable, state: string) {
  const events: string[] = [];
  const live = {
    option: () =>
      Effect.suspend(() => {
        events.push("subject");
        if (state === "failure") return Effect.fail(new Stop({}));
        return Effect.succeed(
          state === "present" ? Option.some(0) : Option.none(),
        );
      }),
    nullable: () =>
      Effect.suspend(() => {
        events.push("subject");
        if (state === "failure") return Effect.fail(new Stop({}));
        return Effect.succeed(state === "present" ? 0 : null);
      }),
    fallback: () =>
      Effect.sync(() => {
        events.push("fallback");
        return 9;
      }),
  };
  const result = await Effect.runPromise(Effect.match(
    Effect.provideService(run(), Source, live),
    { onFailure: (error) => error._tag, onSuccess: (value) => value },
  ));
  return { result, events };
}

console.log(JSON.stringify({
  optionPresent: await observe(option, "present"),
  optionAbsent: await observe(option, "absent"),
  nullablePresent: await observe(nullable, "present"),
  nullableAbsent: await observe(nullable, "absent"),
  failedSubject: await observe(option, "failure"),
  voidIsPresent: withVoid(undefined) === undefined,
  nullIsAbsent: withVoid(null),
  checkedPresent: await Effect.runPromise(checked(Option.some(4), 8)),
  checkedAbsent: await Effect.runPromise(checked(Option.none(), 8)),
  invalidInput: await Effect.runPromise(Effect.match(
    checked(Option.some(4), "invalid"),
    { onFailure: (error) => error._tag, onSuccess: () => "success" },
  )),
}));
