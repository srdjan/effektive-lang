// @light-fp adapter
/// <reference lib="dom" />
// The CodeMirror parts of the playground page: the extension
// arrays of the source editor and of the read-only TypeScript pane, the
// highlight decorations from the core lexer, the hover tooltip, the push model
// for diagnostics, and one dark theme bound to the custom properties of
// `app.css`.

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import {
  bracketMatching,
  HighlightStyle,
  syntaxHighlighting,
} from "@codemirror/language";
import { type Diagnostic, setDiagnostics } from "@codemirror/lint";
import { EditorState, type Extension, type Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightSpecialChars,
  hoverTooltip,
  keymap,
  lineNumbers,
  type Tooltip,
  tooltips,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { PlaygroundDiagnostic, PlaygroundHover } from "./compile.ts";
import { type HighlightKind, highlightTokens } from "./highlight.ts";
import { type HoverBlock, hoverLines, wrapIndent } from "./model.ts";

/** The answer of the facade for a hover at an offset of the active file. */
type HoverSource = (offset: number) => PlaygroundHover | undefined;

interface SourceOptions {
  /** Called for each hover. The page binds it to the active file. */
  readonly hover: HoverSource;
  /** Called for each view update, with the update of the editor. */
  readonly onUpdate: (update: ViewUpdate) => void;
}

const KIND_MARKS: Readonly<Record<HighlightKind, Decoration>> = {
  keyword: Decoration.mark({ class: "pg-keyword" }),
  builtin: Decoration.mark({ class: "pg-builtin" }),
  type: Decoration.mark({ class: "pg-type" }),
  string: Decoration.mark({ class: "pg-string" }),
  number: Decoration.mark({ class: "pg-number" }),
  comment: Decoration.mark({ class: "pg-comment" }),
  operator: Decoration.mark({ class: "pg-operator" }),
};

function buildMarks(text: string): DecorationSet {
  return Decoration.set(
    highlightTokens(text).map((range) =>
      KIND_MARKS[range.kind].range(range.from, range.to)
    ),
  );
}

/** Marks the tokens of the core lexer again after each document change. */
const highlightPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildMarks(view.state.doc.toString());
    }

    update(update: ViewUpdate): void {
      if (update.docChanged) {
        this.decorations = buildMarks(update.state.doc.toString());
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const indentMarks = new Map<number, Decoration>();

function indentMark(columns: number): Decoration {
  let mark = indentMarks.get(columns);
  if (mark === undefined) {
    mark = Decoration.line({
      attributes: { style: `--wrap-indent: ${columns}ch` },
    });
    indentMarks.set(columns, mark);
  }
  return mark;
}

function buildIndents(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const { doc, tabSize } = view.state;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = doc.lineAt(pos);
      ranges.push(indentMark(wrapIndent(line.text, tabSize)).range(line.from));
      pos = line.to + 1;
    }
  }
  return Decoration.set(ranges);
}

/**
 * Sets `--wrap-indent` on each visible line. The theme turns it into a hanging
 * indent, so a wrapped part of a line starts past the indent of that line.
 */
const wrapIndentPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildIndents(view);
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildIndents(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function blockElement(block: HoverBlock): HTMLElement {
  const root = document.createElement("div");
  root.className = "pg-hover-block";
  const label = document.createElement("div");
  label.className = "pg-hover-label";
  label.textContent = block.label;
  const body = document.createElement(block.code ? "pre" : "p");
  body.className = block.code ? "pg-hover-code" : "pg-hover-note";
  body.textContent = block.text;
  root.append(label, body);
  return root;
}

function hoverExtension(source: HoverSource): Extension {
  return hoverTooltip((_view, offset): Tooltip | null => {
    const hit = source(offset);
    const lines = hoverLines(hit);
    if (hit === undefined || lines.tooltip.length === 0) return null;
    return {
      pos: hit.from,
      end: hit.to,
      above: true,
      create: () => {
        const dom = document.createElement("div");
        dom.className = "pg-hover";
        dom.append(...lines.tooltip.map(blockElement));
        return { dom };
      },
    };
  });
}

/**
 * Clamps source-pane tooltips to the `#source-pane` editor box so hover and
 * diagnostic tooltips never bleed horizontally over `#output-pane`.
 */
const sourceTooltips: Extension = tooltips({
  position: "absolute",
  tooltipSpace: (view) => view.dom.getBoundingClientRect(),
});

export type FocusModality = "keyboard" | "pointer";

export interface FocusKeyEvent {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly inEditor: boolean;
}

/**
 * Updates the focus modality after a `keydown` event. Shortcuts and pure
 * modifier keys leave modality unchanged. `Tab` always marks keyboard
 * navigation, even when leaving an editor; other keys mark keyboard navigation
 * only outside an editor so typing after a pointer click stays in pointer mode.
 */
export function modalityAfterKeydown(
  current: FocusModality,
  event: FocusKeyEvent,
): FocusModality {
  if (event.metaKey || event.ctrlKey || event.altKey) return current;
  if (
    event.key === "Shift" ||
    event.key === "Control" ||
    event.key === "Alt" ||
    event.key === "Meta"
  ) {
    return current;
  }
  if (event.key === "Tab") return "keyboard";
  if (event.inEditor) return current;
  return "keyboard";
}

const KEYBOARD_FOCUS_CLASS = "keyboard-focus";

interface DocumentModality {
  modality: FocusModality;
  refs: number;
  readonly onKeydown: (event: KeyboardEvent) => void;
  readonly onPointer: () => void;
}

const documentModalities = new WeakMap<Document, DocumentModality>();

function acquireModality(doc: Document): DocumentModality {
  const existing = documentModalities.get(doc);
  if (existing !== undefined) {
    existing.refs += 1;
    return existing;
  }
  const tracker: DocumentModality = {
    modality: "pointer",
    refs: 1,
    onKeydown(event: KeyboardEvent): void {
      const target = event.target;
      const inEditor = target instanceof Element &&
        target.closest(".cm-editor") !== null;
      tracker.modality = modalityAfterKeydown(tracker.modality, {
        key: event.key,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        inEditor,
      });
    },
    onPointer(): void {
      tracker.modality = "pointer";
    },
  };
  doc.addEventListener("keydown", tracker.onKeydown, true);
  doc.addEventListener("pointerdown", tracker.onPointer, true);
  doc.addEventListener("mousedown", tracker.onPointer, true);
  documentModalities.set(doc, tracker);
  return tracker;
}

function releaseModality(doc: Document, tracker: DocumentModality): void {
  tracker.refs -= 1;
  if (tracker.refs > 0) return;
  doc.removeEventListener("keydown", tracker.onKeydown, true);
  doc.removeEventListener("pointerdown", tracker.onPointer, true);
  doc.removeEventListener("mousedown", tracker.onPointer, true);
  documentModalities.delete(doc);
}

function focusHostOf(view: EditorView): HTMLElement {
  return view.dom.closest<HTMLElement>(".pane") ?? view.dom;
}

/**
 * Tracks keyboard vs pointer focus for CodeMirror panes. Chromium matches
 * `:focus-visible` on pointer clicks inside `contenteditable`, so the pane
 * toggles `.keyboard-focus` explicitly on keyboard focus entry instead.
 */
const keyboardFocusPlugin = ViewPlugin.fromClass(
  class {
    private readonly doc: Document;
    private readonly tracker: DocumentModality;
    private readonly host: HTMLElement;
    private readonly onPointerDown: () => void;
    private readonly onFocusIn: (event: FocusEvent) => void;
    private readonly onFocusOut: (event: FocusEvent) => void;

    constructor(private readonly view: EditorView) {
      this.doc = view.dom.ownerDocument;
      this.tracker = acquireModality(this.doc);
      this.host = focusHostOf(view);
      this.onPointerDown = () => {
        this.tracker.modality = "pointer";
        this.host.classList.remove(KEYBOARD_FOCUS_CLASS);
      };
      this.onFocusIn = (event: FocusEvent) => {
        const from = event.relatedTarget;
        if (from instanceof Node && this.view.dom.contains(from)) return;
        this.host.classList.toggle(
          KEYBOARD_FOCUS_CLASS,
          this.tracker.modality === "keyboard",
        );
      };
      this.onFocusOut = (event: FocusEvent) => {
        const to = event.relatedTarget;
        if (to instanceof Node && this.view.dom.contains(to)) return;
        this.host.classList.remove(KEYBOARD_FOCUS_CLASS);
      };
      view.dom.addEventListener("pointerdown", this.onPointerDown, true);
      view.dom.addEventListener("mousedown", this.onPointerDown, true);
      view.dom.addEventListener("focusin", this.onFocusIn);
      view.dom.addEventListener("focusout", this.onFocusOut);
      if (view.hasFocus && this.tracker.modality === "keyboard") {
        this.host.classList.add(KEYBOARD_FOCUS_CLASS);
      }
    }

    destroy(): void {
      this.view.dom.removeEventListener(
        "pointerdown",
        this.onPointerDown,
        true,
      );
      this.view.dom.removeEventListener("mousedown", this.onPointerDown, true);
      this.view.dom.removeEventListener("focusin", this.onFocusIn);
      this.view.dom.removeEventListener("focusout", this.onFocusOut);
      this.host.classList.remove(KEYBOARD_FOCUS_CLASS);
      releaseModality(this.doc, this.tracker);
    }
  },
);

/**
 * The theme of both panes. Every color is a custom property of `app.css`, so
 * the page owns the palette. The pane fills its host. `.cm-scroller` scrolls,
 * and the page does not.
 */
const theme: Extension = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--code-ink)",
    backgroundColor: "var(--code-bg)",
    fontSize: "var(--code-size)",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--font-code)",
    lineHeight: "1.5",
  },
  ".cm-content": {
    caretColor: "var(--code-ink)",
    padding: "0.5rem 0",
    outline: "none",
  },
  // A hanging indent: the first part of a line keeps the 6px start of the base
  // theme, and each wrapped part starts `--wrap-indent` further right.
  ".cm-line": {
    paddingLeft: "calc(6px + var(--wrap-indent, 0ch))",
    textIndent: "calc(-1 * var(--wrap-indent, 0ch))",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--code-ink)",
    borderLeftWidth: "2px",
  },
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "var(--code-selection)" },
  ".cm-gutters": {
    backgroundColor: "var(--code-bg)",
    color: "var(--code-comment)",
    border: "none",
  },
  ".cm-activeLine": { backgroundColor: "var(--code-active-line)" },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--code-active-line)",
    color: "var(--code-ink)",
  },
  "&.cm-focused .cm-matchingBracket": {
    backgroundColor: "var(--code-selection)",
    outline: "1px solid var(--code-comment)",
  },
  "&.cm-focused .cm-nonmatchingBracket": {
    backgroundColor: "transparent",
    outline: "1px solid var(--code-error)",
  },
  ".cm-panels": {
    backgroundColor: "var(--code-raised)",
    color: "var(--code-ink)",
  },
  // A white ring gives the lift on the dark pane. The transparent border keeps
  // an edge in forced-colors mode. `overflow: hidden` clips the square bar of a
  // diagnostic to the rounded corners.
  ".cm-tooltip": {
    backgroundColor: "var(--code-raised)",
    color: "var(--code-ink)",
    border: "1px solid transparent",
    borderRadius: "4px",
    boxShadow: "0 0 0 1px oklch(1 0 0 / 0.08)",
    overflow: "hidden",
  },
  ".cm-tooltip-lint": { padding: "0", margin: "0" },
  ".cm-diagnostic-error": { borderLeft: "5px solid var(--code-error)" },
  ".cm-diagnosticSource": {
    fontSize: "0.8125rem",
    opacity: "1",
    color: "var(--code-comment)",
  },
  ".cm-lintRange-error": {
    backgroundImage: "none",
    paddingBottom: "0",
    textDecoration: "underline wavy var(--code-error)",
    textDecorationThickness: "2px",
    textUnderlineOffset: "3px",
  },
  ".cm-lintRange-active": { backgroundColor: "var(--code-selection)" },
  ".pg-keyword": { color: "var(--code-keyword)" },
  ".pg-builtin": { color: "var(--code-builtin)" },
  ".pg-type": { color: "var(--code-type)" },
  ".pg-string": { color: "var(--code-string)" },
  ".pg-number": { color: "var(--code-number)" },
  ".pg-comment": { color: "var(--code-comment)" },
  ".pg-operator": { color: "var(--code-operator)" },
  ".pg-hover": { padding: "0.5rem 0.75rem", maxWidth: "100%" },
  ".pg-hover-block + .pg-hover-block": { marginTop: "0.5rem" },
  ".pg-hover-label": {
    fontFamily: "var(--font)",
    fontSize: "0.8125rem",
    color: "var(--code-comment)",
  },
  ".pg-hover-code, .pg-hover-note": {
    margin: "0.125rem 0 0",
    fontFamily: "var(--font-code)",
    fontSize: "0.875rem",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    wordBreak: "break-word",
  },
}, { dark: true });

/** Colors for the tokens of the generated TypeScript, from the same palette. */
const generatedStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--code-keyword)" },
  {
    tag: [tags.string, tags.special(tags.string)],
    color: "var(--code-string)",
  },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--code-number)" },
  { tag: tags.comment, color: "var(--code-comment)" },
  { tag: [tags.typeName, tags.className], color: "var(--code-type)" },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: "var(--code-builtin)",
  },
  { tag: tags.operator, color: "var(--code-operator)" },
]);

/**
 * The extensions of every source state. All states of the page use this array,
 * because the extensions live in the state and `view.setState` replaces them.
 * It does not bind Tab, so that Tab leaves the editor.
 */
export function sourceExtensions(options: SourceOptions): Extension[] {
  return [
    highlightSpecialChars(),
    history(),
    drawSelection(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    lineNumbers(),
    bracketMatching(),
    highlightActiveLine(),
    EditorView.lineWrapping,
    wrapIndentPlugin,
    EditorView.contentAttributes.of({ "aria-label": "Source code" }),
    highlightPlugin,
    sourceTooltips,
    hoverExtension(options.hover),
    keyboardFocusPlugin,
    theme,
    EditorView.updateListener.of(options.onUpdate),
  ];
}

export function outputExtensions(): Extension[] {
  return [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    javascript({ typescript: true }),
    syntaxHighlighting(generatedStyle),
    lineNumbers(),
    EditorView.lineWrapping,
    wrapIndentPlugin,
    EditorView.contentAttributes.of({
      "aria-label": "Generated TypeScript",
      "aria-readonly": "true",
      tabindex: "0",
    }),
    keyboardFocusPlugin,
    theme,
  ];
}

function toLintDiagnostics(
  list: readonly PlaygroundDiagnostic[],
  docLength: number,
): Diagnostic[] {
  return list.map((d) => {
    const from = Math.min(d.from, docLength);
    return {
      from,
      to: Math.max(from, Math.min(d.to, docLength)),
      severity: d.severity,
      message: d.message,
      source: d.code,
    };
  });
}

/**
 * Shows `list` as the diagnostics of the source view. An empty list clears
 * them. Offsets past the end of the document are clamped, because CodeMirror
 * throws a `RangeError` for them.
 */
export function showDiagnostics(
  view: EditorView,
  list: readonly PlaygroundDiagnostic[],
): void {
  view.dispatch(
    setDiagnostics(
      view.state,
      toLintDiagnostics(list, view.state.doc.length),
    ),
  );
}
