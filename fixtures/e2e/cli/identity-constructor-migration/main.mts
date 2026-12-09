import { Effect } from "effect";
import {
  captured,
  capturedProof,
  contextual,
  direct,
  directProof,
  Stored,
  wire,
} from "./m.ts";

const stored = Stored.make({ id: "p1" });
const called = direct(stored);
const bound = captured(stored);

console.log(JSON.stringify({
  stored,
  called,
  bound,
  calledWire: await Effect.runPromise(wire(called)),
  boundWire: await Effect.runPromise(wire(bound)),
  calledProof: [directProof({ n: 2 }), directProof({ n: 0 })],
  boundProof: [capturedProof({ n: 2 }), capturedProof({ n: 0 })],
  contextual: contextual(),
}));
