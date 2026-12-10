import { create, createVisible, read } from "./use.ts";
import { makeNode, makeSecret, plain } from "./domain.ts";

const item = create();
console.log(JSON.stringify({
  item,
  value: read(item),
  node: makeNode(),
  secret: makeSecret(),
  plain: plain(),
  visible: createVisible(),
}));
