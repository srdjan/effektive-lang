import { Effect } from "effect";
import {
  captured,
  capturedProof,
  contextual,
  direct,
  directProof,
  pipe,
  pipeProof,
  Stored,
  wire,
} from "./m.ts";

const stored = Stored.make({ id: "p1" });
const piped = pipe(stored);
const called = direct(stored);
const bound = captured(stored);

console.log(JSON.stringify({
  stored,
  piped,
  called,
  bound,
  pipedWire: await Effect.runPromise(wire(piped)),
  calledWire: await Effect.runPromise(wire(called)),
  boundWire: await Effect.runPromise(wire(bound)),
  pipedProof: [pipeProof({ n: 2 }), pipeProof({ n: 0 })],
  calledProof: [directProof({ n: 2 }), directProof({ n: 0 })],
  boundProof: [capturedProof({ n: 2 }), capturedProof({ n: 0 })],
  contextual: contextual(),
}));
