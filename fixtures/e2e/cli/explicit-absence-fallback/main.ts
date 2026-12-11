import { Effect, Option } from "effect";
import { checked, option, Source, Stop } from "./fallback.ts";

async function observe(state: string) {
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
    fallback: () =>
      Effect.sync(() => {
        events.push("fallback");
        return 9;
      }),
  };
  const result = await Effect.runPromise(Effect.match(
    Effect.provideService(option(), Source, live),
    { onFailure: (error) => error._tag, onSuccess: (value) => value },
  ));
  return { result, events };
}

console.log(JSON.stringify({
  optionPresent: await observe("present"),
  optionAbsent: await observe("absent"),
  failedSubject: await observe("failure"),
  checkedPresent: await Effect.runPromise(checked(Option.some(4), 8)),
  checkedAbsent: await Effect.runPromise(checked(Option.none(), 8)),
  invalidInput: await Effect.runPromise(Effect.match(
    checked(Option.some(4), "invalid"),
    { onFailure: (error) => error._tag, onSuccess: () => "success" },
  )),
}));
