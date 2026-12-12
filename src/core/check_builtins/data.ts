// The pure data builtins: `div`, the rounding builtins `trunc`, `floor`,
// `round`, and `ceil`, `text`, `len`, and `at`. Each one is a builtin instance with a
// closed function type, as the collection builtins are, and lowering turns it
// into a call of that instance. A closed unit value (`Duration`, `Instant`) is
// not an argument of a numeric builtin or of `text`, although it widens to
// `int` elsewhere.

import { combine } from "../effect_set.ts";
import type { DiagnosticCode } from "../diagnostics.ts";
import { type BuiltinInstanceName, isErrorId, shortName } from "../ids.ts";
import { isClosedUnitId } from "../ir.ts";
import { indices } from "../runtime.ts";
import { flattenIdentityMembers } from "../patterns.ts";
import type { NodeId } from "../syntax.ts";
import type { NodeFact, NodeInfo } from "../tables.ts";
import { functionTypeToIr } from "../type_ir.ts";
import { showType, showTypes } from "../type_show.ts";
import type { TypeRef, TypeTable } from "../types.ts";
import type { Arg, BuiltinContext } from "./context.ts";
import { direct, piped, type PreludeCallName, type Rows } from "./rows.ts";

export type DataContext =
  & Pick<
    BuiltinContext,
    | "table"
    | "module"
    | "argInfo"
    | "assignable"
    | "finish"
    | "isError"
  >
  & {
    checkFit(
      node: NodeId,
      found: TypeRef,
      expected: TypeRef | undefined,
      what: string,
    ): DataContext;
    requireNonZero(
      node: NodeId,
      exprType: TypeRef,
      what: string,
    ): DataContext;
    requireInBoundsIndex(
      node: NodeId,
      array: NodeId,
      arrayType: TypeRef,
      index: NodeId,
    ): DataContext;
    report(code: DiagnosticCode, message: string, node: NodeId): DataContext;
    fact(node: NodeId, fact: NodeFact): DataContext;
  };

/** The builtins that take plain numbers and give an `int`. */
type DataName = "div" | "trunc" | "floor" | "round" | "ceil";

function isClosedUnit(table: TypeTable, ref: TypeRef): boolean {
  return flattenIdentityMembers(table, ref).some((member) => {
    let current = table.unfoldTransparent(member);
    for (const _step of indices(table.size() + 1)) {
      const node = table.node(current);
      if (node.kind !== "named") return false;
      if (isClosedUnitId(node.id)) return true;
      if (isErrorId(node.id) || table.isSecret(node.id)) return false;
      const base = table.nominalBodyOf(node.id);
      if (base === undefined) return false;
      current = table.unfoldTransparent(base);
    }
    return false;
  });
}

/** Records the closed function type of a builtin instance and gives the call its result. */
function instanceCall(
  c: DataContext,
  node: NodeId,
  name: BuiltinInstanceName,
  parameters: readonly TypeRef[],
  result: TypeRef,
  infos: readonly NodeInfo[],
): NodeInfo {
  const table = c.table;
  const specialized = table.function({
    execution: "pure",
    parameters: parameters,
    result: result,
    failures: [],
    requirements: [],
  });
  c = c.fact(node, {
    kind: "builtin",
    name: name,
    ir: functionTypeToIr(table, specialized),
  });
  return c.finish(node, result, combine(infos));
}

function dataCall(
  c: DataContext,
  node: NodeId,
  name: DataName,
  args: readonly Arg[],
): NodeInfo {
  const table = c.table;
  const parameters = name === "div" ? [table.int, table.int] : [table.number];
  const infos = args.map((arg, i) => {
    const info = c.argInfo(arg, parameters[i]);
    if (isClosedUnit(table, info.type)) {
      const shown = showTypes(table, [info.type, parameters[i]]);
      const found = shown[0];
      const expected = shown[1];
      c = c.report(
        "type-mismatch/003",
        `the argument has type ${found}, but ${expected} is expected`,
        arg.node,
      );
    } else {
      c = c.checkFit(arg.node, info.type, parameters[i], "the argument");
      if (
        name === "div" && i === 1 && !c.isError(info.type) &&
        c.assignable(info.type, table.int)
      ) {
        c = c.requireNonZero(arg.node, info.type, "the divisor");
      }
    }
    return info;
  });
  return instanceCall(c, node, name, parameters, table.int, infos);
}

/**
 * `text` takes a `number` or a `boolean` and gives a `string`. An `int`, or an
 * identity over one of the three, takes the matching parameter. A closed unit
 * does not widen to the `number` parameter.
 */
function textCall(c: DataContext, node: NodeId, arg: Arg): NodeInfo {
  const table = c.table;
  const info = c.argInfo(arg, undefined);
  let parameter: TypeRef | undefined;
  if (
    !isClosedUnit(table, info.type) && c.assignable(info.type, table.number)
  ) {
    parameter = table.number;
  } else if (c.assignable(info.type, table.boolean)) {
    parameter = table.boolean;
  }
  if (parameter === undefined) {
    c = c.report(
      "type-mismatch/003",
      `the argument has type ${
        showType(table, info.type)
      }, but number or boolean is expected`,
      arg.node,
    );
  }
  return instanceCall(
    c,
    node,
    "text",
    [parameter ?? table.number],
    table.string,
    [
      info,
    ],
  );
}

/**
 * `len` takes a `string` or an array and gives an `int`. An array argument keeps
 * its unfolded array type, so the instance names the element type.
 */
function lenCall(c: DataContext, node: NodeId, arg: Arg): NodeInfo {
  const table = c.table;
  const info = c.argInfo(arg, undefined);
  const unfolded = table.unfold(info.type);
  let parameter: TypeRef | undefined;
  if (
    table.node(unfolded).kind === "array" && c.assignable(info.type, unfolded)
  ) {
    parameter = unfolded;
  } else if (c.assignable(info.type, table.string)) {
    parameter = table.string;
  }
  if (parameter === undefined) {
    c = c.report(
      "type-mismatch/003",
      `the argument has type ${
        showType(table, info.type)
      }, but string or an array is expected`,
      arg.node,
    );
  }
  return instanceCall(c, node, "len", [parameter ?? table.string], table.int, [
    info,
  ]);
}

/**
 * `at` takes an array and an `int` index and gives an `Option` of the element.
 * The instance keeps the unfolded array type, so it names the element type. A
 * closed unit does not widen to the index parameter.
 */
function atCall(
  c: DataContext,
  node: NodeId,
  array: Arg,
  index: Arg,
): NodeInfo {
  const table = c.table;
  const arrayInfo = c.argInfo(array, undefined);
  const unfolded = table.unfold(arrayInfo.type);
  const unfoldedNode = table.node(unfolded);
  const parameter = unfoldedNode.kind === "array" &&
      c.assignable(arrayInfo.type, unfolded)
    ? unfolded
    : undefined;
  if (parameter === undefined && !c.isError(arrayInfo.type)) {
    c = c.report(
      "type-mismatch/003",
      `the argument has type ${
        showType(table, arrayInfo.type)
      }, but an array is expected`,
      array.node,
    );
  }
  const indexInfo = c.argInfo(index, table.int);
  if (isClosedUnit(table, indexInfo.type)) {
    const shown = showTypes(table, [indexInfo.type, table.int]);
    const found = shown[0];
    const expected = shown[1];
    c = c.report(
      "type-mismatch/003",
      `the argument has type ${found}, but ${expected} is expected`,
      index.node,
    );
  } else {
    c = c.checkFit(index.node, indexInfo.type, table.int, "the argument");
  }
  if (parameter === undefined || unfoldedNode.kind !== "array") {
    return c.finish(node, table.error, combine([arrayInfo, indexInfo]));
  }
  return instanceCall(
    c,
    node,
    "at",
    [parameter, table.int],
    table.option(unfoldedNode.element),
    [arrayInfo, indexInfo],
  );
}

/**
 * `get` takes an array and a compile-time in-bounds `int` index (`0 <= i < len(xs)`)
 * and gives the element directly without an `Option` wrapper.
 */
function getCall(
  c: DataContext,
  node: NodeId,
  array: Arg,
  index: Arg,
): NodeInfo {
  const table = c.table;
  const arrayInfo = c.argInfo(array, undefined);
  const unfolded = table.unfold(arrayInfo.type);
  const unfoldedNode = table.node(unfolded);
  const parameter = unfoldedNode.kind === "array" &&
      c.assignable(arrayInfo.type, unfolded)
    ? unfolded
    : undefined;
  if (parameter === undefined && !c.isError(arrayInfo.type)) {
    c = c.report(
      "type-mismatch/003",
      `the argument has type ${
        showType(table, arrayInfo.type)
      }, but an array is expected`,
      array.node,
    );
  }
  const indexInfo = c.argInfo(index, table.int);
  const closedUnitIndex = isClosedUnit(table, indexInfo.type);
  if (closedUnitIndex) {
    const shown = showTypes(table, [indexInfo.type, table.int]);
    const found = shown[0];
    const expected = shown[1];
    c = c.report(
      "type-mismatch/003",
      `the argument has type ${found}, but ${expected} is expected`,
      index.node,
    );
  } else {
    c = c.checkFit(index.node, indexInfo.type, table.int, "the argument");
  }
  if (parameter === undefined || unfoldedNode.kind !== "array") {
    return c.finish(node, table.error, combine([arrayInfo, indexInfo]));
  }
  if (
    array.pre === undefined && !closedUnitIndex && !c.isError(indexInfo.type) &&
    c.assignable(indexInfo.type, table.int)
  ) {
    c = c.requireInBoundsIndex(node, array.node, arrayInfo.type, index.node);
  }
  return instanceCall(
    c,
    node,
    "get",
    [parameter, table.int],
    unfoldedNode.element,
    [arrayInfo, indexInfo],
  );
}

/**
 * `tryInt` converts a `number` to `Option<int>`, returning `Some(x)` when `x`
 * is a safe integer and `None` on `NaN`, infinities, fractions, or overflow.
 */
function tryIntCall(c: DataContext, node: NodeId, arg: Arg): NodeInfo {
  const table = c.table;
  const info = c.argInfo(arg, table.number);
  if (isClosedUnit(table, info.type)) {
    const shown = showTypes(table, [info.type, table.number]);
    const found = shown[0];
    const expected = shown[1];
    c = c.report(
      "type-mismatch/003",
      `the argument has type ${found}, but ${expected} is expected`,
      arg.node,
    );
  } else {
    c = c.checkFit(arg.node, info.type, table.number, "the argument");
  }
  return instanceCall(
    c,
    node,
    "tryInt",
    [table.number],
    table.option(table.int),
    [info],
  );
}

/**
 * `declassify` unwraps one `secret` nominal value into its base type.
 * Direct call only; foreign `sealed secret` types are rejected with `sealed/001`.
 */
function declassifyCall(c: DataContext, node: NodeId, arg: Arg): NodeInfo {
  const table = c.table;
  const info = c.argInfo(arg, undefined);
  if (c.isError(info.type)) {
    return c.finish(node, table.error, combine([info]));
  }
  const secret = table.secretRootOf(info.type);
  if (secret === undefined) {
    c = c.report(
      "type-mismatch/003",
      `\`declassify\` expects a secret type, but got ${
        showType(table, info.type)
      }`,
      arg.node,
    );
    return c.finish(node, table.error, combine([info]));
  }
  if (!table.ownsSealed(c.module, secret)) {
    c = c.report(
      "sealed/001",
      `only the declaring module can declassify the sealed secret type \`${
        shortName(secret)
      }\``,
      node,
    );
  }
  const base = table.identityBaseOf(secret);
  c = c.fact(node, { kind: "declassify", secret: secret });
  return c.finish(node, base ?? table.error, combine([info]));
}

export function dataRows(): Pick<
  Rows<PreludeCallName, DataContext>,
  | "div"
  | "trunc"
  | "floor"
  | "round"
  | "ceil"
  | "text"
  | "len"
  | "at"
  | "get"
  | "tryInt"
  | "declassify"
> {
  return {
    div: {
      prologue: piped(2, "pure", {}),
      handle: (c, node, name, args) => dataCall(c, node, name, args),
    },
    trunc: {
      prologue: piped(1, "pure", {}),
      handle: (c, node, name, args) => dataCall(c, node, name, args),
    },
    floor: {
      prologue: piped(1, "pure", {}),
      handle: (c, node, name, args) => dataCall(c, node, name, args),
    },
    round: {
      prologue: piped(1, "pure", {}),
      handle: (c, node, name, args) => dataCall(c, node, name, args),
    },
    ceil: {
      prologue: piped(1, "pure", {}),
      handle: (c, node, name, args) => dataCall(c, node, name, args),
    },
    text: {
      prologue: piped(1, "pure", {}),
      handle: (c, node, _name, args) => textCall(c, node, args[0]),
    },
    len: {
      prologue: piped(1, "pure", {}),
      handle: (c, node, _name, args) => lenCall(c, node, args[0]),
    },
    at: {
      prologue: piped(2, "pure", {}),
      handle: (c, node, _name, args) => atCall(c, node, args[0], args[1]),
    },
    get: {
      prologue: direct(2, "pure", {}),
      handle: (c, node, _name, args) => getCall(c, node, args[0], args[1]),
    },
    tryInt: {
      prologue: direct(1, "pure", {}),
      handle: (c, node, _name, args) => tryIntCall(c, node, args[0]),
    },
    declassify: {
      prologue: direct(1, "pure", {}),
      handle: (c, node, _name, args) => declassifyCall(c, node, args[0]),
    },
  };
}
