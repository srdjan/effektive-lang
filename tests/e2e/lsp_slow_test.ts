// End-to-end scenarios of the language server. Each test starts the real server
// over stdio in a copy of a project, drives it with the editor-client twin of
// tests/support/e2e_lsp.ts, and compares the receipt with the committed
// receipt.json in fixtures/e2e/lsp/<name>/. `deno task e2e:update` rewrites the
// receipts.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import { withEditor } from "../support/e2e_lsp.ts";

const ERROR_TEXT =
  'type Int = int\ntype Text = string\n\nexport const answer = (): Int => "x"\n';
const FIXED_TEXT =
  "type Int = int\ntype Text = string\n\nexport const answer = (): Int => 42\n";

Deno.test("the editor sees an error in an open document and sees it clear after the fix", async () => {
  const receipt = await runScenario(
    { surface: "lsp", name: "diagnostics-then-fix" },
    (project) =>
      withEditor(project, async (editor) => {
        await editor.initialize();
        const broken = await editor.open("main.eff", ERROR_TEXT, 1);
        assertEquals(
          (broken as { diagnostics: unknown[] }).diagnostics,
          [{
            code: "type-mismatch/003",
            message: "the function body has type string, but Int is expected",
            range: {
              start: { line: 3, character: 33 },
              end: { line: 3, character: 36 },
            },
            severity: 1,
            source: "effektive",
          }],
        );
        const fixed = await editor.change("main.eff", FIXED_TEXT, 2);
        assertEquals(
          (fixed as { diagnostics: unknown[] }).diagnostics,
          [],
        );
      }),
  );
  assertReceipt(receipt);
});

Deno.test("the editor sees the type of a name on hover", async () => {
  const receipt = await runScenario(
    { surface: "lsp", name: "hover-shows-type" },
    (project) =>
      withEditor(project, async (editor) => {
        await editor.initialize();
        await editor.open("main.eff", FIXED_TEXT, 1);
        const hover = await editor.hover("main.eff", {
          line: 3,
          character: 14,
        });
        assertEquals(
          (hover as { contents: { value: string } }).contents.value,
          "```effektive\nanswer() => Int\n```\n\n```typescript\n(): Int\n```",
        );
      }),
  );
  assertReceipt(receipt);
});

Deno.test("the editor jumps from a use of a type name to its declaration", async () => {
  const receipt = await runScenario(
    {
      surface: "lsp",
      name: "definition-finds-type",
      source: "e2e/lsp/hover-shows-type",
    },
    (project) =>
      withEditor(project, async (editor) => {
        await editor.initialize();
        await editor.open("main.eff", FIXED_TEXT, 1);
        const definition = await editor.definition("main.eff", {
          line: 3,
          character: 27,
        });
        assertEquals(definition, {
          uri: "file://<root>/main.eff",
          range: {
            start: { line: 0, character: 5 },
            end: { line: 0, character: 8 },
          },
        });
      }),
  );
  assertReceipt(receipt);
});

const QUALIFIED_STAGE_COMPLETION_TEXT = `type Order = { id: string }

service Orders {
  idempotent save(order: Order): void
}

const direct = (order: Order): void with Orders.save ~> Orders.save(order)
const staged = (order: Order): void with Orders.save ~>
  order |>
    Orders.save()
const stagedCopy = (order: Order): Order =>
  order |> Order
const directCopy = (order: Order): Order =>
  Order(order)
const stagedBuiltin = () => 4 |> round
const directBuiltin = () => round(4)
const stagedTraversal = () => [4] |> map((n) => n)
const stagedEffect = () ~> ({}) |> all
const directEffect = () ~> all({})
const keep = (order: Order, _other: Order): Order => order
const stagedFunction = (order: Order): Order => order |> keep(order)
`;

Deno.test("the editor offers retired stages in direct calls", async () => {
  const receipt = await runScenario(
    {
      surface: "lsp",
      name: "qualified-stage-completion",
      source: "e2e/lsp/arrow-quick-fix",
    },
    (project) =>
      withEditor(project, async (editor) => {
        await editor.initialize();
        const opened = await editor.open(
          "main.eff",
          QUALIFIED_STAGE_COMPLETION_TEXT,
          1,
        );
        assertEquals((opened as { diagnostics: unknown[] }).diagnostics, [{
          code: "type-mismatch/015",
          message: "write a direct call for this service stage",
          range: {
            start: { line: 9, character: 4 },
            end: { line: 9, character: 15 },
          },
          severity: 1,
          source: "effektive",
        }, {
          code: "type-mismatch/015",
          message: "write a direct call for this constructor stage",
          range: {
            start: { line: 11, character: 11 },
            end: { line: 11, character: 16 },
          },
          severity: 1,
          source: "effektive",
        }, {
          code: "type-mismatch/015",
          message: "write a direct call for the builtin `round`",
          range: {
            start: { line: 14, character: 33 },
            end: { line: 14, character: 38 },
          },
          severity: 1,
          source: "effektive",
        }, {
          code: "type-mismatch/015",
          message: "write a direct call for the builtin `map`",
          range: {
            start: { line: 16, character: 37 },
            end: { line: 16, character: 40 },
          },
          severity: 1,
          source: "effektive",
        }, {
          code: "type-mismatch/015",
          message: "write a direct call for the builtin `all`",
          range: {
            start: { line: 17, character: 35 },
            end: { line: 17, character: 38 },
          },
          severity: 1,
          source: "effektive",
        }, {
          code: "type-mismatch/015",
          message: "write a direct call for this function stage",
          range: {
            start: { line: 20, character: 57 },
            end: { line: 20, character: 61 },
          },
          severity: 1,
          source: "effektive",
        }]);
        assertEquals(
          await editor.completion("main.eff", {
            line: 6,
            character: 48,
          }),
          {
            isIncomplete: false,
            items: [{
              label: "save",
              kind: 2,
              textEdit: {
                range: {
                  start: { line: 6, character: 48 },
                  end: { line: 6, character: 52 },
                },
                newText: "save",
              },
            }],
          },
        );
        assertEquals(
          await editor.completion("main.eff", {
            line: 6,
            character: 63,
          }),
          {
            isIncomplete: false,
            items: [{
              label: "save",
              kind: 2,
              textEdit: {
                range: {
                  start: { line: 6, character: 63 },
                  end: { line: 6, character: 67 },
                },
                newText: "save",
              },
            }],
          },
        );
        assertEquals(
          await editor.completion("main.eff", {
            line: 9,
            character: 11,
          }),
          { isIncomplete: false, items: [] },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 11, character: 16 }),
          { isIncomplete: false, items: [] },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 13, character: 7 }),
          {
            isIncomplete: false,
            items: [{
              label: "Order",
              kind: 7,
              textEdit: {
                range: {
                  start: { line: 13, character: 2 },
                  end: { line: 13, character: 7 },
                },
                newText: "Order",
              },
            }],
          },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 14, character: 38 }),
          { isIncomplete: false, items: [] },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 15, character: 33 }),
          {
            isIncomplete: false,
            items: [{
              label: "round",
              kind: 3,
              textEdit: {
                range: {
                  start: { line: 15, character: 28 },
                  end: { line: 15, character: 33 },
                },
                newText: "round",
              },
            }],
          },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 16, character: 40 }),
          { isIncomplete: false, items: [] },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 17, character: 38 }),
          { isIncomplete: false, items: [] },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 20, character: 59 }),
          { isIncomplete: false, items: [] },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 20, character: 57 }),
          { isIncomplete: false, items: [] },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 20, character: 64 }),
          {
            isIncomplete: false,
            items: [{
              label: "order",
              kind: 6,
              textEdit: {
                range: {
                  start: { line: 20, character: 62 },
                  end: { line: 20, character: 67 },
                },
                newText: "order",
              },
            }],
          },
        );
        assertEquals(
          await editor.hover("main.eff", { line: 17, character: 36 }),
          null,
        );
        assertEquals(
          await editor.hover("main.eff", { line: 17, character: 33 }),
          null,
        );
        assertEquals(
          await editor.completion("main.eff", { line: 18, character: 30 }),
          {
            isIncomplete: false,
            items: [{
              label: "all",
              kind: 3,
              textEdit: {
                range: {
                  start: { line: 18, character: 27 },
                  end: { line: 18, character: 30 },
                },
                newText: "all",
              },
            }],
          },
        );
      }),
  );
  assertReceipt(receipt);
});

const SEPARATOR_SLOT_TEXT = `type Text = string

service Users {
  read(): Text
  write(): void
}

service Audit {
  write(): void
}

export const load = (): Text with Users.read |  ~> Users.read()
export type Provided = Layer<Users | , never, never>
export type Required = Layer<Users, never, >
`;

Deno.test("the editor offers slot entries after a separator and a space", async () => {
  const receipt = await runScenario(
    {
      surface: "lsp",
      name: "separator-slot-completion",
      source: "e2e/lsp/arrow-quick-fix",
    },
    (project) =>
      withEditor(project, async (editor) => {
        await editor.initialize();
        await editor.open("main.eff", SEPARATOR_SLOT_TEXT, 1);
        const requirement = {
          start: { line: 11, character: 47 },
          end: { line: 11, character: 47 },
        };
        assertEquals(
          await editor.completion("main.eff", { line: 11, character: 47 }),
          {
            isIncomplete: false,
            items: [
              {
                label: "Audit.write",
                kind: 2,
                textEdit: { range: requirement, newText: "Audit.write" },
              },
              {
                label: "Scope",
                kind: 8,
                textEdit: { range: requirement, newText: "Scope" },
              },
              {
                label: "Users.read",
                kind: 2,
                textEdit: { range: requirement, newText: "Users.read" },
              },
              {
                label: "Users.write",
                kind: 2,
                textEdit: { range: requirement, newText: "Users.write" },
              },
            ],
          },
        );
        const provided = {
          start: { line: 12, character: 37 },
          end: { line: 12, character: 37 },
        };
        assertEquals(
          await editor.completion("main.eff", { line: 12, character: 37 }),
          {
            isIncomplete: false,
            items: [
              {
                label: "Audit",
                kind: 8,
                textEdit: { range: provided, newText: "Audit" },
              },
              {
                label: "Users",
                kind: 8,
                textEdit: { range: provided, newText: "Users" },
              },
            ],
          },
        );
        const layerRequirement = {
          start: { line: 13, character: 43 },
          end: { line: 13, character: 43 },
        };
        assertEquals(
          await editor.completion("main.eff", { line: 13, character: 43 }),
          {
            isIncomplete: false,
            items: [
              {
                label: "Audit.write",
                kind: 2,
                textEdit: { range: layerRequirement, newText: "Audit.write" },
              },
              {
                label: "Scope",
                kind: 8,
                textEdit: { range: layerRequirement, newText: "Scope" },
              },
              {
                label: "Users.read",
                kind: 2,
                textEdit: { range: layerRequirement, newText: "Users.read" },
              },
              {
                label: "Users.write",
                kind: 2,
                textEdit: { range: layerRequirement, newText: "Users.write" },
              },
            ],
          },
        );
      }),
  );
  assertReceipt(receipt);
});

const BODY_KEYWORD_TEXT = `type Int = int

export const f = (): Int => {
  const sealed = 1
  sealed ta
}
`;

Deno.test("the editor offers no declaration keyword after a local named sealed", async () => {
  const receipt = await runScenario(
    {
      surface: "lsp",
      name: "body-keyword-completion",
      source: "e2e/lsp/arrow-quick-fix",
    },
    (project) =>
      withEditor(project, async (editor) => {
        await editor.initialize();
        await editor.open("main.eff", BODY_KEYWORD_TEXT, 1);
        const word = {
          start: { line: 4, character: 9 },
          end: { line: 4, character: 11 },
        };
        assertEquals(
          await editor.completion("main.eff", { line: 4, character: 11 }),
          {
            isIncomplete: false,
            items: [{
              label: "takeSink",
              kind: 3,
              textEdit: { range: word, newText: "takeSink" },
            }],
          },
        );
      }),
  );
  assertReceipt(receipt);
});

const RETYPED_TEXT =
  'type Int = int\ntype Text = string\n\nexport const answer = (): Text => "x"\n';

Deno.test("the editor sees the new type on hover after a fix of an error", async () => {
  const receipt = await runScenario(
    {
      surface: "lsp",
      name: "hover-after-fix",
      source: "e2e/lsp/diagnostics-then-fix",
    },
    (project) =>
      withEditor(project, async (editor) => {
        await editor.initialize();
        await editor.open("main.eff", ERROR_TEXT, 1);
        await editor.change("main.eff", RETYPED_TEXT, 2);
        const hover = await editor.hover("main.eff", {
          line: 3,
          character: 14,
        });
        assertEquals(
          (hover as { contents: { value: string } }).contents.value,
          "```effektive\nanswer() => Text\n```\n\n```typescript\n(): Text\n```",
        );
      }),
  );
  assertReceipt(receipt);
});

const EFFECT_TEXT = Deno.readTextFileSync(
  new URL(
    "../../fixtures/e2e/lsp/semantic-effect-modifier/main.eff",
    import.meta.url,
  ),
);

Deno.test("the editor marks a reference to an effectful function and leaves a pure reference plain", async () => {
  const receipt = await runScenario(
    { surface: "lsp", name: "semantic-effect-modifier" },
    (project) =>
      withEditor(project, async (editor) => {
        await editor.initialize();
        await editor.open("main.eff", EFFECT_TEXT, 1);
        assertEquals(await editor.semanticTokens("main.eff", EFFECT_TEXT), [
          "6:6 markPaid function declaration,readonly",
          "6:18 order parameter declaration,readonly",
          "7:7 order parameter readonly",
          "9:6 saveOrder function declaration,readonly,effect",
          "9:19 order parameter declaration,readonly",
          "10:14 order parameter readonly",
          "11:2 order parameter readonly",
          "14:13 settle function declaration,readonly,effect",
          "14:23 order parameter declaration,readonly",
          "16:8 keep variable declaration,readonly",
          "16:16 kept parameter declaration,readonly",
          "16:32 saveOrder function readonly,effect",
          "16:42 kept parameter readonly",
          "17:2 keep variable readonly,effect",
          "17:7 markPaid function readonly",
          "17:16 order parameter readonly",
        ]);
        const hoverValue = async (line: number, character: number) =>
          ((await editor.hover("main.eff", { line, character })) as {
            contents: { value: string };
          }).contents.value;
        assertEquals(
          (await hoverValue(6, 8)).split("\n")[1],
          "markPaid(order: Order) => Order",
        );
        assertEquals(
          (await hoverValue(9, 8)).split("\n")[1],
          "saveOrder(order: Order) ~> Order with Orders.save",
        );
      }),
  );
  assertReceipt(receipt);
});

const ARROW_TEXT = Deno.readTextFileSync(
  new URL("../../fixtures/e2e/lsp/arrow-quick-fix/main.eff", import.meta.url),
);
const ARROW_FIXED_TEXT = ARROW_TEXT.replace("=> Orders", "~> Orders");
const CHECKED_UNKNOWN_TEXT = `type Count = int
const read = (n: Count): Count => n
export const entry = (input: unknown): Count fails SchemaError ~> read(input.amount)
`;
const CHECKED_UNKNOWN_COMMENT_TEXT = `type Count = int
const read = (n: Count): Count => n
export const entry = (input: /* keep */ unknown): Count fails SchemaError ~> read(input.amount)
`;
const CHECKED_INFERRED_TEXT = `type Count = int
const read = (n: Count): Count => n
export const entry = (input): Count fails SchemaError ~> read(input.amount)
`;

Deno.test("the editor offers quick fixes for arrows and a shorthand record field", async () => {
  const receipt = await runScenario(
    { surface: "lsp", name: "arrow-quick-fix" },
    (project) =>
      withEditor(project, async (editor) => {
        await editor.initialize();
        const opened = await editor.open("main.eff", ARROW_TEXT, 1);
        const diagnostic = {
          code: "execution-mode/006",
          message: "the function runs effects, so its arrow must be `~>`",
          range: {
            start: { line: 6, character: 33 },
            end: { line: 6, character: 35 },
          },
          relatedInformation: [{
            location: {
              uri: "file://<root>/main.eff",
              range: {
                start: { line: 6, character: 36 },
                end: { line: 6, character: 54 },
              },
            },
            message: "requires `Orders.save` here",
          }],
          severity: 1,
          source: "effektive",
        };
        assertEquals(
          (opened as { diagnostics: unknown[] }).diagnostics,
          [diagnostic],
        );
        const actions = await editor.codeActions("main.eff", diagnostic.range);
        assertEquals(actions, [{
          title: "Write `~>`",
          kind: "quickfix",
          diagnostics: [{
            range: diagnostic.range,
            severity: 1,
            code: "execution-mode/006",
            source: "effektive",
            message: "the function runs effects, so its arrow must be `~>`",
          }],
          edit: {
            documentChanges: [{
              textDocument: { uri: "file://<root>/main.eff", version: 1 },
              edits: [{ range: diagnostic.range, newText: "~>" }],
            }],
          },
        }]);
        const fixed = await editor.change("main.eff", ARROW_FIXED_TEXT, 2);
        assertEquals((fixed as { diagnostics: unknown[] }).diagnostics, []);

        const bare = await editor.change(
          "main.eff",
          "type Int = int\ntype Whole = int where n => n >= 0\n",
          3,
        );
        const range = {
          start: { line: 1, character: 23 },
          end: { line: 1, character: 24 },
        };
        const syntaxDiagnostic = {
          range: range,
          severity: 1,
          code: "syntax/017",
          source: "effektive",
          message: "put parentheses around the arrow parameter: `(n)`",
        };
        assertEquals((bare as { diagnostics: unknown[] }).diagnostics, [
          syntaxDiagnostic,
        ]);
        assertEquals(await editor.codeActions("main.eff", range), [{
          title: "Write `(n)`",
          kind: "quickfix",
          diagnostics: [syntaxDiagnostic],
          edit: {
            documentChanges: [{
              textDocument: { uri: "file://<root>/main.eff", version: 3 },
              edits: [{ range: range, newText: "(n)" }],
            }],
          },
        }]);
        const wrapped = await editor.change(
          "main.eff",
          "type Int = int\ntype Whole = int where (n) => n >= 0\n",
          4,
        );
        assertEquals((wrapped as { diagnostics: unknown[] }).diagnostics, []);

        const shorthand = await editor.change(
          "main.eff",
          "type Int = int\nconst n: Int = 1\nconst value = { n }\n",
          5,
        );
        const fieldRange = {
          start: { line: 2, character: 16 },
          end: { line: 2, character: 17 },
        };
        const fieldDiagnostic = {
          range: fieldRange,
          severity: 1,
          code: "syntax/018",
          source: "effektive",
          message: "write the record field as `n: n`",
        };
        assertEquals((shorthand as { diagnostics: unknown[] }).diagnostics, [
          fieldDiagnostic,
        ]);
        assertEquals(await editor.codeActions("main.eff", fieldRange), [{
          title: "Write `n: n`",
          kind: "quickfix",
          diagnostics: [fieldDiagnostic],
          edit: {
            documentChanges: [{
              textDocument: { uri: "file://<root>/main.eff", version: 5 },
              edits: [{ range: fieldRange, newText: "n: n" }],
            }],
          },
        }]);
        const explicit = await editor.change(
          "main.eff",
          "type Int = int\nconst n: Int = 1\nconst value = { n: n }\n",
          6,
        );
        assertEquals((explicit as { diagnostics: unknown[] }).diagnostics, []);

        const service = `type Count = int
service Store {
  read(): Count
  write(): void
}
export const load = (): Count with Store ~> Store.read()
export type Live = Layer<Store>
`;
        const legacy = await editor.change("main.eff", service, 7);
        const requirementRange = {
          start: { line: 5, character: 35 },
          end: { line: 5, character: 40 },
        };
        const requirementDiagnostic = {
          range: requirementRange,
          severity: 1,
          code: "requirement-contract/005",
          source: "effektive",
          message: "write the required methods of service `Store`",
        };
        assertEquals((legacy as { diagnostics: unknown[] }).diagnostics, [
          requirementDiagnostic,
        ]);
        assertEquals(await editor.codeActions("main.eff", requirementRange), [{
          title: "Write explicit service methods",
          kind: "quickfix",
          diagnostics: [requirementDiagnostic],
          edit: {
            documentChanges: [{
              textDocument: { uri: "file://<root>/main.eff", version: 7 },
              edits: [{
                range: requirementRange,
                newText: "Store.read | Store.write",
              }],
            }],
          },
        }]);
        assertEquals(
          await editor.completion("main.eff", { line: 5, character: 38 }),
          {
            isIncomplete: false,
            items: [{
              label: "Store.read",
              kind: 2,
              textEdit: { range: requirementRange, newText: "Store.read" },
            }, {
              label: "Store.write",
              kind: 2,
              textEdit: { range: requirementRange, newText: "Store.write" },
            }],
          },
        );
        assertEquals(
          await editor.completion("main.eff", { line: 6, character: 28 }),
          {
            isIncomplete: false,
            items: [{
              label: "Store",
              kind: 8,
              textEdit: {
                range: {
                  start: { line: 6, character: 25 },
                  end: { line: 6, character: 30 },
                },
                newText: "Store",
              },
            }],
          },
        );
        const repaired = await editor.change(
          "main.eff",
          service.replace("with Store", "with Store.read | Store.write"),
          8,
        );
        assertEquals((repaired as { diagnostics: unknown[] }).diagnostics, []);
        assertEquals(
          await editor.completion("main.eff", { line: 5, character: 38 }),
          {
            isIncomplete: false,
            items: [{
              label: "Store",
              kind: 8,
              textEdit: { range: requirementRange, newText: "Store" },
            }],
          },
        );
        const commented = await editor.change(
          "main.eff",
          service.replace(
            "with Store",
            "with Store /* acquired together */ | Scope",
          ),
          9,
        );
        assertEquals((commented as { diagnostics: unknown[] }).diagnostics, [
          requirementDiagnostic,
        ]);
        assertEquals(
          await editor.codeActions("main.eff", requirementRange),
          [],
        );

        const checkedUnknown = await editor.change(
          "main.eff",
          CHECKED_UNKNOWN_TEXT,
          10,
        );
        const annotationRange = {
          start: { line: 2, character: 27 },
          end: { line: 2, character: 36 },
        };
        const annotationDiagnostic = {
          range: annotationRange,
          severity: 1,
          code: "type-mismatch/016",
          source: "effektive",
          message: "omit the `unknown` annotation for this checked entry input",
        };
        assertEquals(
          (checkedUnknown as { diagnostics: unknown[] }).diagnostics,
          [annotationDiagnostic],
        );
        assertEquals(
          await editor.codeActions("main.eff", annotationRange),
          [{
            title: "Omit the `unknown` annotation",
            kind: "quickfix",
            diagnostics: [annotationDiagnostic],
            edit: {
              documentChanges: [{
                textDocument: {
                  uri: "file://<root>/main.eff",
                  version: 10,
                },
                edits: [{ range: annotationRange, newText: "" }],
              }],
            },
          }],
        );

        const commentedUnknown = await editor.change(
          "main.eff",
          CHECKED_UNKNOWN_COMMENT_TEXT,
          11,
        );
        const commentedAnnotationRange = {
          start: { line: 2, character: 27 },
          end: { line: 2, character: 47 },
        };
        const commentedAnnotationDiagnostic = {
          range: commentedAnnotationRange,
          severity: 1,
          code: "type-mismatch/016",
          source: "effektive",
          message: "omit the `unknown` annotation for this checked entry input",
        };
        assertEquals(
          (commentedUnknown as { diagnostics: unknown[] }).diagnostics,
          [commentedAnnotationDiagnostic],
        );
        assertEquals(
          await editor.codeActions("main.eff", commentedAnnotationRange),
          [],
        );

        const inferred = await editor.change(
          "main.eff",
          CHECKED_INFERRED_TEXT,
          12,
        );
        assertEquals((inferred as { diagnostics: unknown[] }).diagnostics, []);
      }),
  );
  assertReceipt(receipt);
});

Deno.test("the editor rejects stale nested-project edits and versions fresh renames", async () => {
  const receipt = await runScenario(
    {
      surface: "lsp",
      name: "nested-project-rename",
      source: "e2e/cli/watch-nested-project",
    },
    (project) =>
      withEditor(project, async (editor) => {
        const child = "inner/m.eff";
        const childText = await Deno.readTextFile(`${project.root}/${child}`);
        const mainText = `import { two } from "./inner/m.eff"
const one = () => two()

service Audit { done(): void }
const save = () => Audit.done()
`;
        const position = { line: 1, character: 18 };
        const callerRange = {
          start: position,
          end: { line: 1, character: 21 },
        };
        const declarationRange = {
          start: { line: 1, character: 13 },
          end: { line: 1, character: 16 },
        };
        const arrowRange = {
          start: { line: 4, character: 16 },
          end: { line: 4, character: 18 },
        };

        await editor.initialize();
        await editor.open("main.eff", mainText, 7);
        const closed = await editor.rename("main.eff", position, "renamed");
        await editor.open(
          child,
          childText.replace("export const", "/* Shift */ export const"),
          9,
        );
        const stalePreparation = await editor.prepareRename(
          "main.eff",
          position,
        );
        const staleRename = await editor.rename(
          "main.eff",
          position,
          "renamed",
        );
        const staleActions = await editor.codeActions("main.eff", arrowRange);

        await editor.change(child, childText, 10);
        const prepared = await editor.prepareRename("main.eff", position);
        const fresh = await editor.rename("main.eff", position, "renamed");
        const freshActions = await editor.codeActions("main.eff", arrowRange);

        const outer = { uri: "file://<root>/main.eff", version: 7 };
        const callerChange = {
          textDocument: outer,
          edits: [
            {
              range: {
                start: { line: 0, character: 9 },
                end: { line: 0, character: 12 },
              },
              newText: "renamed",
            },
            { range: callerRange, newText: "renamed" },
          ],
        };
        const declarationEdits = [{
          range: declarationRange,
          newText: "renamed",
        }];
        assertEquals(closed, {
          documentChanges: [{
            textDocument: { uri: "file://<root>/inner/m.eff", version: null },
            edits: declarationEdits,
          }, callerChange],
        });
        const stale = {
          error: {
            code: -32801,
            message:
              "The document changed; request this edit again using the current text.",
          },
        };
        assertEquals(stalePreparation, stale);
        assertEquals(staleRename, stale);
        assertEquals(staleActions, []);
        assertEquals(prepared, { range: callerRange, placeholder: "two" });
        assertEquals(fresh, {
          documentChanges: [{
            textDocument: { uri: "file://<root>/inner/%6D.eff", version: 10 },
            edits: declarationEdits,
          }, callerChange],
        });
        assertEquals(freshActions, [{
          title: "Write `~>`",
          kind: "quickfix",
          diagnostics: [{
            range: arrowRange,
            severity: 1,
            code: "execution-mode/006",
            source: "effektive",
            message: "the function runs effects, so its arrow must be `~>`",
          }],
          edit: {
            documentChanges: [{
              textDocument: outer,
              edits: [{ range: arrowRange, newText: "~>" }],
            }],
          },
        }]);
      }, {
        documentUri: (path, uri) =>
          path === "inner/m.eff" ? uri.replace("/m.eff", "/%6D.eff") : uri,
      }),
  );
  assertReceipt(receipt);
});
