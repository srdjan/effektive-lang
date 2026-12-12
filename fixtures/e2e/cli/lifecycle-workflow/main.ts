import { Effect, Exit } from "effect";
import {
  adjustPaid,
  cancelOrder,
  createOrder,
  decodeOrder,
  payOrder,
  shipOrder,
} from "./orders.ts";

const pending = createOrder("ord-1", 500);
const paid = await Effect.runPromise(payOrder(pending, "rcpt-9"));
const adjusted = await Effect.runPromise(adjustPaid(paid, 750));
const shipped = shipOrder(adjusted, "trk-42");

const cancelledPending = await Effect.runPromise(cancelOrder(pending, "buyer"));
const cancelShippedExit = await Effect.runPromiseExit(
  cancelOrder(shipped, "too late"),
);

const decoded = await Effect.runPromise(
  decodeOrder({
    _tag: "contracts#Paid",
    id: "ord-2",
    total: 900,
    receipt: "rcpt-10",
  }),
);

console.log(
  JSON.stringify({
    shippedTag: shipped._tag,
    adjustedTotal: adjusted.total,
    tracking: shipped.tracking,
    cancelledTag: cancelledPending._tag,
    cancelShippedFailed: Exit.isFailure(cancelShippedExit),
    decodedTag: decoded._tag,
  }),
);
