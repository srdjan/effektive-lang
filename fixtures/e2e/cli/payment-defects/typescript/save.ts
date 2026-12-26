// @light-fp adapter
import { Effect } from "effect";
import {
  Ledger,
  type LedgerDown,
  Mail,
  type MailDown,
  type Paid,
} from "./contracts.ts";

export const record = (
  order: Paid,
): Effect.Effect<void, LedgerDown | MailDown, Ledger | Mail> =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const mail = yield* Mail;
    yield* Effect.retry(
      Effect.andThen(ledger.save(order), mail.send(order.id)),
      { times: 3 },
    );
  });
