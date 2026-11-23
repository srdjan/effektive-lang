// Emission of the Stream and Sink builtins: the stream operators and the sink
// operators.
import { bracketed, join } from "../doc.ts";
import {
  at,
  callArguments,
  concurrencyArguments,
  type Emitted,
  emitted,
  flush,
  type Kid,
  plainEmitted,
  PREC,
} from "../emitted.ts";
import { resolvedAs } from "../type_query.ts";
import type { ExprOf } from "../shape.ts";
import { channelTypeArguments, typeArguments, typeDoc } from "../types.ts";
import type { ExprCore } from "./context.ts";
type StreamStructuralKind =
  | "unfold"
  | "map-effect"
  | "take-sink"
  | "transduce-stream"
  | "buffer-stream";
export function streamStructural(
  c: ExprCore,
  e: ExprOf<StreamStructuralKind>,
  kid: Kid,
): Emitted {
  if (e.kind === "unfold") {
    const stream = c.scope.effect("Stream");
    const effect = c.scope.effect("Effect");
    const option = c.scope.effect("Option");
    const state = c.scope.temp();
    const callback = c.effectCallback(e.next);
    const seedFn = c.functionTypeOf(e.seed.type);
    const nextFn = c.functionTypeOf(e.next.type);
    const nextOption = nextFn === undefined
      ? undefined
      : c.scope.resolve(nextFn.result);
    const nextPair = nextOption?.kind === "option"
      ? c.scope.resolve(nextOption.element)
      : undefined;
    const nextStateFn = nextPair?.kind === "tuple" &&
        nextPair.elements.length === 2
      ? c.functionTypeOf(nextPair.elements[1])
      : undefined;
    let extract: Emitted;
    if (
      seedFn?.execution === "effect" && nextPair?.kind === "tuple" &&
      nextPair.elements.length === 2 && nextStateFn?.execution === "pure"
    ) {
      const opt = c.scope.temp();
      const pair = c.scope.temp();
      const names = nextStateFn.parameters.map(() => c.scope.temp());
      const liftParams = bracketed(
        "(",
        ")",
        names.map((n, i) => [
          n,
          ": ",
          typeDoc(c.scope, nextStateFn.parameters[i], undefined),
        ]),
        false,
      );
      const lifted = plainEmitted(c.arrow(
        liftParams,
        plainEmitted([
          `${effect}.succeed`,
          callArguments([
            plainEmitted([`${pair}[1](`, join(", ", names), ")"]),
          ]),
        ]),
        undefined,
      ));
      const tuple = emitted(
        [
          bracketed(
            "[",
            "]",
            [plainEmitted(`${pair}[0]`), lifted].map(flush),
            false,
          ),
          " as const",
        ],
        PREC.relational,
        undefined,
      );
      const mapPair = plainEmitted(c.arrow(`(${pair})`, tuple, undefined));
      extract = plainEmitted(c.arrow(
        `(${opt})`,
        plainEmitted([
          `${option}.getOrUndefined`,
          callArguments([
            plainEmitted([
              `${option}.map`,
              callArguments([plainEmitted(opt), mapPair]),
            ]),
          ]),
        ]),
        undefined,
      ));
    } else {
      extract = plainEmitted(`${option}.getOrUndefined`);
    }
    const next = plainEmitted([
      `${effect}.map`,
      callArguments([
        plainEmitted([
          at(callback, PREC.member),
          callArguments([plainEmitted(state)]),
        ]),
        extract,
      ]),
    ]);
    return plainEmitted([
      `${stream}.unfold`,
      callArguments([
        kid(e.seed, undefined),
        plainEmitted(c.arrow(`(${state})`, next, undefined)),
      ]),
    ]);
  }
  if (e.kind === "map-effect") {
    const stream = c.scope.effect("Stream");
    return plainEmitted([
      `${stream}.mapEffect`,
      callArguments([
        kid(e.stream, undefined),
        c.effectCallback(e.transform),
        ...concurrencyArguments(e.concurrency),
      ]),
    ]);
  }
  if (e.kind === "take-sink") {
    const type = resolvedAs(
      c.scope,
      e.type,
      "sink",
      "takeSink has no Sink type",
    );
    return plainEmitted([
      `${c.scope.effect("Sink")}.take`,
      typeArguments([typeDoc(c.scope, type.input, undefined)]),
      callArguments([
        plainEmitted(String(e.count)),
      ]),
    ]);
  }
  if (e.kind === "transduce-stream") {
    const message = "transduction has invalid operands";
    const source = resolvedAs(c.scope, e.stream.type, "stream", message);
    const sink = resolvedAs(c.scope, e.sink.type, "sink", message);
    return plainEmitted([
      `${c.scope.effect("Stream")}.transduce`,
      typeArguments([
        typeDoc(c.scope, sink.input, undefined),
        ...channelTypeArguments(c.scope, source.effects),
        typeDoc(c.scope, sink.result, undefined),
        ...channelTypeArguments(c.scope, sink.effects),
      ]),
      callArguments([kid(e.stream, undefined), kid(e.sink, undefined)]),
    ]);
  }
  if (e.kind === "buffer-stream") {
    const stream = c.scope.effect("Stream");
    return plainEmitted([
      `${stream}.buffer`,
      callArguments([
        kid(e.stream, undefined),
        plainEmitted(`{ capacity: ${e.capacity}, strategy: "suspend" }`),
      ]),
    ]);
  }
  const unreachable: never = e;
  return unreachable;
}
