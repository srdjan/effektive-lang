import { Effect } from "effect";
import { decodeUser, encodeUser } from "./m.ts";

const decoded = await Effect.runPromise(decodeUser({ name: "Ada" }));
const encoded = await Effect.runPromise(encodeUser(decoded));
console.log(JSON.stringify({ decoded, encoded }));
