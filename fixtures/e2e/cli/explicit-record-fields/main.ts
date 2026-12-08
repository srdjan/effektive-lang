import {
  type Article,
  bareBlock,
  findState,
  read,
} from "./canonical/records.ts";

const events: string[] = [];
function load(): Article {
  events.push("load");
  return {
    get id() {
      events.push("id");
      return 2;
    },
    get revision() {
      events.push("revision");
      return 3;
    },
    get audit() {
      events.push("audit");
      return 8;
    },
  };
}

console.log(JSON.stringify({
  result: read(load),
  events,
  state: findState(() => ({ state: "ready" })),
  block: bareBlock(11),
}));
