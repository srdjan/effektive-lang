// @light-fp adapter
// In-memory doubles for the command-line tests: a file system in a map, a
// recorded `deno check` runner, and a scripted watch source.

// The shared in-memory HostIo double now lives next to the port it fakes. These
// re-exports keep the command-line tests importing it from the same path.
export { memoryFs, memoryIo } from "../src/host/memory_io.ts";
export type { MemoryIo, MemoryOptions } from "../src/host/memory_io.ts";

/** Joins the root to each relative path of a file set. */
export function under(
  root: string,
  files: Readonly<Record<string, string>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [path, text] of Object.entries(files)) {
    result[root === "." ? path : `${root}/${path}`] = text;
  }
  return result;
}
