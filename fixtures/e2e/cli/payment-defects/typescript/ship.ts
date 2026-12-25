// @light-fp adapter
import { Shipped, type TrackingId, type Unpaid } from "./contracts.ts";

export const ship = (order: Unpaid, tracking: TrackingId): Shipped =>
  new Shipped({ id: order.id, tracking });
