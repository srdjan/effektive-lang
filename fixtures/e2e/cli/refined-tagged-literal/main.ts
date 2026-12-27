import { Option } from "effect";
import {
  constant,
  inCall,
  inField,
  inList,
  inSome,
  inUnion,
  make,
} from "./app.ts";

console.log(JSON.stringify({
  make: make(),
  constant,
  inField: inField().order,
  inList: inList(),
  inSome: Option.getOrNull(inSome()),
  inCall: inCall(),
  inUnion: inUnion(),
}));
