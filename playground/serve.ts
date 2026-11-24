// @light-fp adapter
// Builds the playground, then serves the output on 127.0.0.1:8790.
// Run it with `deno task playground:serve`.

import { serveDir } from "@std/http/file-server";
import { join } from "@std/path";
import { build, describeBuildError, REPOSITORY_ROOT } from "./build.ts";

const OUT_DIR = join(REPOSITORY_ROOT, "playground", "dist");
const HOSTNAME = "127.0.0.1";
const PORT = 8790;

/** Sends a request to the static file server after checking the Host header. */
export function route(request: Request): Response | Promise<Response> {
  // A DNS-rebinding page is same-origin under another host name.
  if (request.headers.get("host") !== `${HOSTNAME}:${PORT}`) {
    return new Response("wrong host", { status: 403 });
  }
  return serveDir(request, { fsRoot: OUT_DIR, quiet: true });
}

if (import.meta.main) {
  const result = await build(OUT_DIR);
  if (!result.ok) {
    console.error(describeBuildError(result.error));
    Deno.exit(1);
  }
  const { appBytes, appGzipBytes } = result.value;
  console.log(`app.js: ${appBytes} bytes, ${appGzipBytes} bytes after gzip`);
  console.log(`http://${HOSTNAME}:${PORT}/`);
  Deno.serve(
    { hostname: HOSTNAME, port: PORT, onListen: () => {} },
    (request) => route(request),
  );
}
