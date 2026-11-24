// Tests for the static file routing of `playground/serve.ts`.

import { assertEquals } from "@std/assert";
import { route } from "../playground/serve.ts";

const HOST = "127.0.0.1:8790";

Deno.test("route refuses a foreign or missing Host with 403", async () => {
  for (const headers of [{ Host: "evil.example:8790" }, {}]) {
    const request = new Request(`http://${HOST}/index.html`, {
      method: "GET",
      headers,
    });
    const response = await route(request);
    assertEquals(response.status, 403);
    assertEquals(await response.text(), "wrong host");
  }
});

Deno.test("route delegates a local Host request to static serving", async () => {
  const request = new Request(
    `http://${HOST}/definitely-not-a-playground-asset.txt`,
    {
      method: "GET",
      headers: { Host: HOST },
    },
  );
  const response = await route(request);
  assertEquals(response.status, 404);
  await response.body?.cancel();
});
