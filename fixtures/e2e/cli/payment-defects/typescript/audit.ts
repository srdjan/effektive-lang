// @light-fp adapter
import { Effect, Redacted } from "effect";

export const audit = (
  card: Redacted.Redacted<string>,
): Effect.Effect<void> => Effect.log("charged card " + Redacted.value(card));
