// The data that the emitter produces for one module. spans.ts reads it.
import type { SpanRecord } from "./doc.ts";
export type EmittedModule = {
  readonly module: string;
  /** The generated file, relative to the project root: `users.ts` for `users.eff`. */
  readonly path: string;
  readonly text: string;
  /** Generated ranges of the printed declarations and expressions. `buildSpanTable` turns them into the span table. */
  readonly spans: readonly SpanRecord[];
};
