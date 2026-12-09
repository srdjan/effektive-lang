// Generated from main.eff by the Effektive compiler. Do not edit.

import { Effect } from "effect";
import { Name, StoreUnavailable, Users } from "./users-service.ts";
import { displayName } from "./users.ts";

export const main = (): Effect.Effect<Name, StoreUnavailable, Users> =>
  displayName("u1");
//# sourceMappingURL=main.ts.map
