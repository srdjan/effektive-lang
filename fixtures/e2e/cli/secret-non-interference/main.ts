import { Effect, Exit, Layer } from "effect";
import { authHeader, issueKey, parseRequest, Vault } from "./auth.ts";
import { authorize, rotateKey } from "./app.ts";

const parsed = await Effect.runPromise(
  parseRequest({ apiKey: "sk-live-abc", role: "admin", tenant: "acme" }),
);

const emptyExit = await Effect.runPromiseExit(
  parseRequest({ apiKey: "", role: "admin", tenant: "acme" }),
);

const goodVault = Layer.succeed(Vault, {
  check: (key) => Effect.succeed(authHeader(key) === "Bearer sk-live-abc"),
  rotate: () => Effect.succeed(issueKey()),
});

const authorized = await Effect.runPromise(
  authorize({ apiKey: "sk-live-abc", role: "user", tenant: "acme" }).pipe(
    Effect.provide(goodVault),
  ),
);

const rotated = await Effect.runPromise(
  rotateKey().pipe(Effect.provide(goodVault)),
);

const rogueVault = Layer.succeed(Vault, {
  check: () => Effect.succeed(false),
  rotate: () => Effect.succeed("sk-raw-leak" as unknown as typeof rotated),
});

const rogueExit = await Effect.runPromiseExit(
  rotateKey().pipe(Effect.provide(rogueVault)),
);

console.log(
  JSON.stringify({
    apiKeyString: String(parsed.apiKey),
    apiKeyJson: JSON.stringify(parsed.apiKey),
    roleString: String(parsed.role),
    tenant: parsed.tenant,
    emptyRejected: Exit.isFailure(emptyExit),
    authorized,
    rotatedRedacted: String(rotated),
    rogueRejected: Exit.isFailure(rogueExit),
    header: authHeader(issueKey()),
  }),
);
