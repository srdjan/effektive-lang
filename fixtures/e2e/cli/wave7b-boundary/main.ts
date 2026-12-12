import { Cause, Effect, Exit, Option, Redacted } from "effect";
import {
  describeUser,
  Endpoint,
  Int,
  NonEmptyHost,
  NonEmptyPorts,
  parseEndpoint,
  parseKey,
  parseRange,
  parseValidPorts,
  Port,
  portBounds,
  Text,
  UserId,
} from "./domain.ts";
import { decodeEndpointAll, registerEndpoint } from "./boundary.ts";

const uid: UserId = UserId.make("u_42");
const validPorts = parseValidPorts(
  [0, 80, 70000, 443, -1].map((n) => Int.make(n)),
);
const goodEp = parseEndpoint(Text.make("example.com"), Int.make(443));
const badEp = parseEndpoint(Text.make(""), Int.make(443));
const goodRange = parseRange(Int.make(80), Int.make(443));
const badRange = parseRange(Int.make(443), Int.make(80));
const goodKey = parseKey(Text.make("secret-1234"));
const badKey = parseKey(Text.make("short"));
const bounds = portBounds(
  NonEmptyPorts.make([Port.make(80), Port.make(8080), Port.make(443)]),
);

const allExit = Effect.runSyncExit(decodeEndpointAll({ host: "", port: 0 }));
const allMsg = Exit.isFailure(allExit)
  ? String(Cause.squash(allExit.cause))
  : "";

const checkedBadExit = Effect.runSyncExit(
  registerEndpoint({ host: "", port: 0, extra: 1 } as unknown as Endpoint),
);
const checkedBadMsg = Exit.isFailure(checkedBadExit)
  ? String(Cause.squash(checkedBadExit.cause))
  : "";

const checkedOk = Effect.runSync(
  registerEndpoint(
    Endpoint.make({
      host: NonEmptyHost.make("api.local"),
      port: Port.make(8443),
    }),
  ),
);

console.log(
  JSON.stringify({
    user: describeUser(uid),
    validPorts: validPorts,
    goodEp: Option.isSome(goodEp) ? goodEp.value : null,
    badEpNone: Option.isNone(badEp),
    goodRangeOk: Option.isSome(goodRange) && goodRange.value.lo === 80 &&
      goodRange.value.hi === 443,
    badRangeNone: Option.isNone(badRange),
    goodKeyOk: Option.isSome(goodKey) &&
      Redacted.value(goodKey.value) === "secret-1234",
    badKeyNone: Option.isNone(badKey),
    bounds: bounds,
    allErrorsBoth: allMsg.includes("host cannot be empty") &&
      allMsg.includes("port must be 1..65535"),
    checkedExportsBoth: checkedBadMsg.includes("host cannot be empty") &&
      checkedBadMsg.includes("port must be 1..65535"),
    checkedOk: checkedOk,
  }),
);
