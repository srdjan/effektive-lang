import { assertEquals } from "@std/assert";
import {
  builtinInstanceId,
  builtinInstanceName,
  knownBuiltinInstanceName,
  methodOfCapability,
  moduleOfId,
  nameOfId,
  serviceOfCapability,
} from "../src/core/ids.ts";

Deno.test("a builtin instance id round-trips its name", () => {
  const id = builtinInstanceId("users", "map", "0123456789ab");
  assertEquals(id, "value:users#$builtin/map/0123456789ab");
  assertEquals(builtinInstanceName(id), "map");
});

Deno.test("builtinInstanceName rejects other identities", () => {
  assertEquals(builtinInstanceName("value:m#map"), undefined);
  assertEquals(builtinInstanceName("type:m#$builtin/x/1"), undefined);
  assertEquals(builtinInstanceName("local:m#f/x"), undefined);
});

Deno.test("knownBuiltinInstanceName rejects a name that is not a collection builtin", () => {
  assertEquals(
    knownBuiltinInstanceName("value:m#$builtin/mystery/1"),
    undefined,
  );
  assertEquals(knownBuiltinInstanceName("value:m#$builtin/fold/1"), "fold");
});

Deno.test("moduleOfId returns the text between the colon and the hash", () => {
  assertEquals(moduleOfId("type:users#User"), "users");
  assertEquals(moduleOfId(":m#x"), "m");
});

Deno.test("moduleOfId returns undefined when the colon is missing or after the hash", () => {
  assertEquals(moduleOfId("foo#bar"), undefined);
  assertEquals(moduleOfId("a#b:c"), undefined);
  assertEquals(moduleOfId("type:users"), undefined);
});

Deno.test("nameOfId returns the text after the hash up to a dot", () => {
  assertEquals(nameOfId("type:users#User"), "User");
  assertEquals(nameOfId("cap:users#Users.find"), "Users");
  assertEquals(nameOfId("#Name"), "Name");
  assertEquals(nameOfId("type:users"), undefined);
  assertEquals(nameOfId("m#.x"), "");
});

Deno.test("methodOfCapability returns the text after the dot", () => {
  assertEquals(methodOfCapability("cap:users#Users.find"), "find");
  assertEquals(methodOfCapability("cap:users#Users"), undefined);
  assertEquals(methodOfCapability("cap:foo.bar"), undefined);
});

Deno.test("serviceOfCapability replaces the capability prefix with the service prefix", () => {
  assertEquals(
    serviceOfCapability("cap:users#Users.find"),
    "service:users#Users",
  );
  assertEquals(serviceOfCapability("cap:users#Users"), undefined);
  assertEquals(serviceOfCapability("cap:users.Users"), undefined);
});
