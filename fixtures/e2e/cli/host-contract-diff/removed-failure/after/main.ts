import { Effect } from "effect";
import { find } from "./m.ts";

export const program = find("a").pipe(
  Effect.catchTag("m#Missing", () => Effect.succeed("none")),
);
