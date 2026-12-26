import { Effect } from "effect";
import { read } from "./m.ts";

await Effect.runPromise(read("a"));
