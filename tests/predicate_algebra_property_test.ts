import { assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { addLinear, type Linear } from "../src/core/linear.ts";
import { parse } from "../src/core/parse.ts";
import { predicateFromSource } from "../src/core/predicate_source.ts";
import {
  and,
  comparison,
  constant,
  entails,
  normalizeInteger,
  not,
  or,
  type Predicate,
  termKey,
} from "../src/core/predicates.ts";
import { kindOf, SyntaxKind } from "../src/core/syntax.ts";
import { kidsOf, kidsOfKind } from "../src/core/syntax_queries.ts";
import { TypeTable } from "../src/core/types.ts";
import {
  compareIntegers,
  decimalText,
  describe,
  DOMAIN,
  evaluate,
  generalTerm,
  generate,
  isAcceptedClause,
  linearForm,
  linearNormalForm,
  linearValue,
  OPERATORS,
  pick,
  printSourcePredicate,
  scaleOf,
  sourcePredicate,
  TERMS,
  termValue,
  truthTable,
  validDecimalText,
  wideAssignment,
} from "./support/predicate_gen.ts";

// IV-F40, IV-F41, IV-F44, IV-F45, IV-F46, IV-F47: property tests of the
// predicate algebra. Each law draws its inputs from a literal seed table and
// asserts the literal count of each outcome.

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34];

// IV-F40: `normalizeInteger` reads a decimal string exactly when a literal
// regular expression accepts it, and it gives the `BigInt` spelling.
const DECIMAL_PATTERN = /^[+-]?[0-9]+$/;
const DECIMALS_PER_SEED = 250;

Deno.test("IV-F40: normalizeInteger reads a decimal string exactly when the pattern accepts it", () => {
  const counts = { accepted: 0, rejected: 0, signed: 0, leadingZero: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < DECIMALS_PER_SEED; step++) {
      const text = decimalText(random);
      const where = `seed ${seed}, step ${step}, text ${JSON.stringify(text)}`;
      const result = normalizeInteger(text);
      const offset = comparison(TERMS[0], text, "<", TERMS[1], "0");
      if (DECIMAL_PATTERN.test(text)) {
        counts.accepted++;
        if (text[0] === "+" || text[0] === "-") counts.signed++;
        if (/^[+-]?0[0-9]/.test(text)) counts.leadingZero++;
        assertEquals(
          result,
          { ok: true, value: BigInt(text).toString() },
          where,
        );
        assertEquals(
          result.ok && normalizeInteger(result.value),
          result,
          `normalizeInteger is not idempotent (${where})`,
        );
        assertEquals(
          offset.ok,
          true,
          `comparison rejects an offset (${where})`,
        );
      } else {
        counts.rejected++;
        assertEquals(
          result,
          { ok: false, error: { tag: "invalid-integer", value: text } },
          where,
        );
        assertEquals(
          offset,
          { ok: false, error: { tag: "invalid-integer", value: text } },
          `comparison accepts an offset (${where})`,
        );
      }
    }
  }
  assertEquals(counts, {
    accepted: 1340,
    rejected: 660,
    signed: 674,
    leadingZero: 1037,
  });
});

// IV-F41: `and`, `or`, and `not` return a normal form.
type Junction = "and" | "or";
const PREDICATES_PER_SEED = 60;

function isNormal(predicate: Predicate): boolean {
  switch (predicate.kind) {
    case "constant":
    case "difference":
    case "real-difference":
    case "equals-literal":
      return true;
    case "not":
      return predicate.operand.kind !== "constant" &&
        predicate.operand.kind !== "not" && isNormal(predicate.operand);
    case "and":
    case "or":
      return predicate.operands.length >= 2 &&
        predicate.operands.every((operand) =>
          operand.kind !== "constant" && operand.kind !== predicate.kind &&
          isNormal(operand)
        );
  }
}

function rebuild(predicate: Predicate): Predicate {
  switch (predicate.kind) {
    case "constant":
    case "difference":
    case "real-difference":
    case "equals-literal":
      return predicate;
    case "not":
      return not(rebuild(predicate.operand));
    case "and":
      return and(predicate.operands.map(rebuild));
    case "or":
      return or(predicate.operands.map(rebuild));
  }
}

Deno.test("IV-F41: and, or, and not return a normal form, and not is an involution", () => {
  const counts = {
    predicates: 0,
    constant: 0,
    involutions: 0,
    junctions: 0,
    constantJunctions: 0,
    flattened: 0,
  };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < PREDICATES_PER_SEED; step++) {
      const predicate = generate(random, 3);
      const where = `seed ${seed}, step ${step}, predicate ${
        describe(predicate)
      }`;
      counts.predicates++;
      assertEquals(isNormal(predicate), true, `not normal (${where})`);
      assertEquals(
        rebuild(predicate),
        predicate,
        `a second normalization changes the form (${where})`,
      );
      const twice = not(not(predicate));
      assertEquals(
        truthTable(twice),
        truthTable(predicate),
        `not(not(p)) differs from p (${where})`,
      );
      if (predicate.kind === "constant") {
        counts.constant++;
      } else {
        counts.involutions++;
        assertEquals(twice, predicate, `not(not(p)) is not p (${where})`);
      }
      // A raw operand list with constants and nested nodes of the same kind.
      const kind: Junction = random() < 0.5 ? "and" : "or";
      const operands: Predicate[] = [];
      const size = Math.floor(random() * 5);
      for (let index = 0; index < size; index++) {
        const roll = random();
        operands.push(
          roll < 0.2
            ? constant(random() < 0.5)
            : roll < 0.4
            ? (kind === "and" ? and : or)([
              generate(random, 1),
              generate(random, 1),
            ])
            : generate(random, 2),
        );
      }
      const joined = (kind === "and" ? and : or)(operands);
      const detail = `${where}, ${kind} of ${JSON.stringify(operands)}`;
      counts.junctions++;
      assertEquals(
        isNormal(joined),
        true,
        `the ${kind} is not normal (${detail})`,
      );
      if (joined.kind === "constant") counts.constantJunctions++;
      if (
        operands.some((operand) => operand.kind === kind) &&
        joined.kind === kind
      ) counts.flattened++;
      assertEquals(
        truthTable(joined),
        DOMAIN.map((assignment) =>
          kind === "and"
            ? operands.every((operand) => evaluate(operand, assignment))
            : operands.some((operand) => evaluate(operand, assignment))
        ),
        `the ${kind} changes the truth table (${detail})`,
      );
    }
  }
  assertEquals(counts, {
    predicates: 480,
    constant: 155,
    involutions: 325,
    junctions: 480,
    constantJunctions: 307,
    flattened: 96,
  });
});

// IV-F44: `comparison` equals the integer comparison, and `termKey` is equal
// exactly for equal terms.
const COMPARISONS_PER_SEED = 120;

Deno.test("IV-F44: comparison equals the integer comparison on the domain and on wide assignments", () => {
  const counts = { comparisons: 0, constants: 0, wide: 0, signedOffsets: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < COMPARISONS_PER_SEED; step++) {
      const left = pick(random, TERMS);
      const right = pick(random, TERMS);
      const leftOffset = validDecimalText(random);
      const rightOffset = validDecimalText(random);
      const operator = pick(random, OPERATORS);
      const where =
        `seed ${seed}, step ${step}, ${left.kind} ${leftOffset} ${operator} ${right.kind} ${rightOffset}`;
      const result = comparison(left, leftOffset, operator, right, rightOffset);
      if (!result.ok) {
        throw new Error(`comparison failed: ${result.error.tag} (${where})`);
      }
      counts.comparisons++;
      if (result.value.kind === "constant") counts.constants++;
      if (/^[+-]/.test(leftOffset) || /^[+-]/.test(rightOffset)) {
        counts.signedOffsets++;
      }
      const assignments = [...DOMAIN];
      for (let index = 0; index < 5; index++) {
        assignments.push(wideAssignment(random));
        counts.wide++;
      }
      for (const assignment of assignments) {
        assertEquals(
          evaluate(result.value, assignment),
          compareIntegers(
            operator,
            termValue(left, assignment) + BigInt(leftOffset),
            termValue(right, assignment) + BigInt(rightOffset),
          ),
          `${where}, assignment ${JSON.stringify(assignment)}, predicate ${
            describe(result.value)
          }`,
        );
      }
    }
  }
  assertEquals(counts, {
    comparisons: 960,
    constants: 235,
    wide: 4800,
    signedOffsets: 707,
  });
});

Deno.test("IV-F44: termKey is equal exactly for equal terms", () => {
  const counts = { equal: 0, different: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 300; step++) {
      const left = generalTerm(random);
      const right = random() < 0.3
        ? structuredClone(left)
        : generalTerm(random);
      const same = JSON.stringify(left) === JSON.stringify(right);
      if (same) counts.equal++;
      else counts.different++;
      assertEquals(
        termKey(left) === termKey(right),
        same,
        `seed ${seed}, step ${step}, ${JSON.stringify(left)} and ${
          JSON.stringify(right)
        }`,
      );
    }
  }
  assertEquals(counts, { equal: 943, different: 1457 });
});

// IV-F47: `addLinear` computes the sum for each association and order.
const SUMS_PER_SEED = 150;

Deno.test("IV-F47: addLinear gives the same sum for each association and order", () => {
  const counts = { sums: 0, droppedZeroes: 0, scaleZero: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < SUMS_PER_SEED; step++) {
      const a = linearForm(random);
      const b = linearForm(random);
      const c = linearForm(random);
      const k = scaleOf(random);
      const m = scaleOf(random);
      const assignment = wideAssignment(random);
      const where = `seed ${seed}, step ${step}, k ${k}, m ${m}`;
      counts.sums++;
      if (k === 0n) counts.scaleZero++;
      const sum = addLinear(a, b, k);
      assertEquals(
        linearValue(sum, assignment),
        linearValue(a, assignment) + k * linearValue(b, assignment),
        `the sum has the wrong value (${where})`,
      );
      assertEquals(
        linearNormalForm(addLinear(a, b, 1n)),
        linearNormalForm(addLinear(b, a, 1n)),
        `the order changes the sum (${where})`,
      );
      const zero: Linear = { terms: new Map(), offset: 0n };
      const bScaled = addLinear(zero, b, k);
      assertEquals(
        linearNormalForm(addLinear(sum, c, m)),
        linearNormalForm(addLinear(a, addLinear(bScaled, c, m), 1n)),
        `the association changes the sum (${where})`,
      );
      const back = addLinear(sum, b, -k);
      assertEquals(
        linearNormalForm(back),
        linearNormalForm(a),
        `adding and subtracting b changes a (${where})`,
      );
      if (
        [...back.terms.values()].some((item) => item.coefficient === 0n)
      ) counts.droppedZeroes++;
    }
  }
  assertEquals(counts, { sums: 1200, droppedZeroes: 815, scaleZero: 124 });
});

// IV-F45: a decided `entails` result does not change with a larger budget.
const BUDGETS = [0, 1, 2, 3, 5, 8, 13, 34, 89, 233, 610, 1597, 4000];
const BUDGET_CASES_PER_SEED = 25;

Deno.test("IV-F45: a proved or disproved entailment is the same at each larger budget", () => {
  const counts = {
    cases: 0,
    proved: 0,
    disproved: 0,
    unknown: 0,
    decidedBelowTop: 0,
    unknownBelowTop: 0,
    invalidLimits: 0,
  };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < BUDGET_CASES_PER_SEED; step++) {
      const assumptions = generate(random, 2);
      const predicate = generate(random, 3);
      const where = `seed ${seed}, step ${step}, assumptions ${
        describe(assumptions)
      }, predicate ${describe(predicate)}`;
      counts.cases++;
      const results = BUDGETS.map((maxSteps) => {
        const result = entails(assumptions, predicate, { maxSteps });
        if (!result.ok) {
          throw new Error(`entails failed at ${maxSteps} (${where})`);
        }
        return result.value;
      });
      const again = entails(assumptions, predicate, { maxSteps: 4000 });
      assertEquals(again.ok && again.value, results[results.length - 1], where);
      const decided = results.findIndex((result) =>
        result.status !== "unknown"
      );
      if (decided !== -1) {
        for (const result of results.slice(decided)) {
          assertEquals(
            result,
            results[decided],
            `the result changes with a larger budget (${where})`,
          );
        }
        if (decided < BUDGETS.length - 1) counts.decidedBelowTop++;
      }
      for (const [index, result] of results.entries()) {
        assertEquals(
          result.stepsUsed <= BUDGETS[index],
          true,
          `stepsUsed exceeds the budget ${BUDGETS[index]} (${where})`,
        );
      }
      const final = results[results.length - 1].status;
      if (final === "proved") counts.proved++;
      else if (final === "disproved") counts.disproved++;
      else counts.unknown++;
      if (results[0].status === "unknown" && final !== "unknown") {
        counts.unknownBelowTop++;
      }
      for (const maxSteps of [-1, 1.5, NaN, Infinity]) {
        const result = entails(assumptions, predicate, { maxSteps });
        assertEquals(
          result.ok ? "ok" : result.error.tag,
          "invalid-limit",
          `maxSteps ${maxSteps} gives no invalid-limit (${where})`,
        );
        counts.invalidLimits++;
      }
    }
  }
  assertEquals(counts, {
    cases: 200,
    proved: 57,
    disproved: 30,
    unknown: 113,
    decidedBelowTop: 87,
    unknownBelowTop: 87,
    invalidLimits: 800,
  });
});

// IV-F46: `predicateFromSource` equals a JavaScript evaluation of the clause.
const CLAUSES_PER_SEED = 60;
const POISONED: readonly (readonly [string, string])[] = [
  [
    "n.x * 2 > 0",
    "a refinement integer expression supports only `+` and `-`",
  ],
  [
    "n.x % 2 === 0",
    "a refinement integer expression supports only `+` and `-`",
  ],
  ["!(n.x < 1)", "a refinement does not support `!`"],
  [
    "n.x * 2",
    "a refinement comparison supports only integer addition and subtraction",
  ],
  [
    "n.x % 2",
    "a refinement comparison supports only integer addition and subtraction",
  ],
];

function compileClause(body: string) {
  const text = `type T = { x: int, y: int, z: int } where (n) => ${body}\n`;
  const { tree, diagnostics } = parse("m.eff", text);
  assertEquals(diagnostics, [], `parse of ${text}`);
  const clause = kidsOfKind(
    tree,
    kidsOf(tree, tree.root).filter((node) =>
      kindOf(tree, node) === SyntaxKind.TypeDecl
    )[0],
    SyntaxKind.RefinementClause,
  )[0];
  const table = TypeTable();
  const input = table.record(
    ["x", "y", "z"].map((name) => ({
      name: name,
      type: table.int,
      optional: false,
    })),
  );
  return predicateFromSource(tree, clause, table, input);
}

Deno.test("IV-F46: predicateFromSource equals a JavaScript evaluation of the clause", () => {
  const counts = { accepted: 0, shapeRejected: 0, poisoned: 0, booleans: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < CLAUSES_PER_SEED; step++) {
      const clause = sourcePredicate(random, 2);
      const body = printSourcePredicate(clause);
      const where = `seed ${seed}, step ${step}, clause ${body}`;
      const result = compileClause(body);
      if (isAcceptedClause(clause)) {
        counts.accepted++;
        if (clause.kind === "boolean") counts.booleans++;
        if (!result.ok) {
          throw new Error(`rejected (${where}): ${result.error.message}`);
        }
        const oracle = new Function("n", `return ${body};`);
        assertEquals(
          truthTable(result.value),
          DOMAIN.map((assignment) => oracle(assignment) === true),
          `the truth table differs from JavaScript (${where})`,
        );
      } else {
        counts.shapeRejected++;
        assertEquals(
          result.ok ? undefined : result.error.message,
          "the comparison is not a difference constraint",
          where,
        );
      }
      if (isAcceptedClause(clause)) {
        const [poison, message] = pick(random, POISONED);
        const poisoned = compileClause(`(${poison}) && (${body})`);
        counts.poisoned++;
        assertEquals(
          poisoned.ok ? undefined : poisoned.error.message,
          message,
          `${where}, poison ${poison}`,
        );
      }
    }
  }
  assertEquals(counts, {
    accepted: 212,
    shapeRejected: 268,
    poisoned: 212,
    booleans: 6,
  });
});
