// Fast tests for keyboard focus semantics. The browser tests cover the panes.

import { assertEquals } from "@std/assert";
import {
  type FocusKeyEvent,
  modalityAfterKeydown,
} from "../playground/src/model.ts";

function keyEvent(overrides: Partial<FocusKeyEvent> = {}): FocusKeyEvent {
  return {
    key: "Tab",
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    inEditor: false,
    ...overrides,
  };
}

Deno.test("editor keyboard focus modality tracks Tab and outside keys without triggering on typing or shortcuts", () => {
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Tab", inEditor: false })),
    "keyboard",
  );
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Tab", inEditor: true })),
    "keyboard",
  );
  for (const key of ["a", " ", "Enter", "Backspace", "ArrowRight", "Escape"]) {
    assertEquals(
      modalityAfterKeydown("pointer", keyEvent({ key, inEditor: true })),
      "pointer",
      key,
    );
    assertEquals(
      modalityAfterKeydown("keyboard", keyEvent({ key, inEditor: true })),
      "keyboard",
      key,
    );
  }
  for (const key of ["Enter", " ", "ArrowDown", "Home", "End"]) {
    assertEquals(
      modalityAfterKeydown("pointer", keyEvent({ key, inEditor: false })),
      "keyboard",
      key,
    );
  }
  for (const key of ["Shift", "Control", "Alt", "Meta"]) {
    assertEquals(
      modalityAfterKeydown("pointer", keyEvent({ key, inEditor: false })),
      "pointer",
      key,
    );
    assertEquals(
      modalityAfterKeydown("keyboard", keyEvent({ key, inEditor: false })),
      "keyboard",
      key,
    );
  }
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Tab", metaKey: true })),
    "pointer",
  );
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Tab", ctrlKey: true })),
    "pointer",
  );
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Enter", altKey: true })),
    "pointer",
  );
});
