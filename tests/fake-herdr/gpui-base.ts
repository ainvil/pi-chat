import { app } from "./app.ts";
import { cx } from "./context.ts";
import { element } from "./element.ts";

type Range = { start: number; end: number };
type Token = { id: string; text: string; label?: string };
type Span = { range: Range; token: Token };
type Content = { text: string; tokens?: Span[] };
type Options = { value?: string; placeholder?: string };

/**
 * A text field's state. As in Herdr, `set_value` reports nothing, and every other edit is reported as
 * a "change" once the code that made it is done.
 */
export class Field {
  static new(options: Options = {}): Field {
    return new this(options);
  }

  placeholder: string;
  private content: Content & { tokens: Span[] };
  private selection: Range;
  private handlers = new Map<string, (event: object, context: typeof cx) => void>();

  constructor({ value = "", placeholder = "" }: Options) {
    this.placeholder = placeholder;
    this.content = { text: value, tokens: [] };
    this.selection = { start: value.length, end: value.length };
  }

  value(): string {
    return this.content.text;
  }
  tokens(): Span[] {
    return structuredClone(this.content.tokens);
  }
  set_value(next: string | Content): void {
    const { text, tokens = [] } = typeof next === "string" ? { text: next } : next;
    this.content = { text, tokens };
    this.selection = { start: text.length, end: text.length };
  }
  set_selected_range(range: Range): void {
    this.selection = range;
  }
  /** Puts text in place of the selection, and the cursor after it. Typing a letter does the same. */
  replace(text: string): void {
    this.edit(text);
  }
  replace_with_token(token: Token): void {
    this.edit(token.text, token);
  }

  private edit(text: string, token?: Token): void {
    const { start, end } = this.selection;
    const grown = text.length - (end - start);
    const tokens = this.content.tokens.filter(({ range }) => range.end <= start || range.start >= end)
      .map((t) => (t.range.start >= end ? { ...t, range: { start: t.range.start + grown, end: t.range.end + grown } } : t));
    if (token) tokens.push({ range: { start, end: start + text.length }, token });
    this.content = { text: this.content.text.slice(0, start) + text + this.content.text.slice(end), tokens };
    this.selection = { start: start + text.length, end: start + text.length };
    this.report("change");
  }

  /** The backspace key: the selection goes, or the pill or letter before the cursor. */
  backspace(): void {
    const { start, end } = this.selection;
    if (start === end) {
      const pill = this.content.tokens.find(({ range }) => range.end === end);
      this.selection = { start: pill ? pill.range.start : Math.max(0, start - 1), end };
    }
    this.edit("");
  }

  /** One of the field's own keys (Herdr's input/base/state.rs), as far as a test has needed them. Returns false for any other key. */
  key(chord: string, lines: boolean): boolean {
    const [, shortcut] = (app.platform === "macos" ? /^cmd-(.)$/ : /^ctrl-(.)$/).exec(chord) ?? [];
    const { start, end } = this.selection;
    if (chord === "backspace") this.backspace();
    else if (lines && /^(shift-)?enter$/.test(chord)) this.edit("\n");
    else if (shortcut === "a") this.selection = { start: 0, end: this.content.text.length };
    else if (shortcut === "c" && end > start) app.clipboard = this.content.text.slice(start, end);
    else if (shortcut === "v" && app.clipboard) this.edit(app.clipboard);
    else return /^[cvxyz]$/.test(shortcut ?? "") || /^(left|right|up|down|home|end)$/.test(chord);
    return true;
  }

  on(event: string, handler: (event: object, context: typeof cx) => void): boolean {
    this.handlers.set(event, handler);
    return true;
  }
  report(event: string): void {
    queueMicrotask(() => this.handlers.get(event)?.({}, cx));
  }
  focus(): void {
    if (app.focus === this) return;
    if (app.focus instanceof Field) app.focus.report("blur");
    app.focus = this;
    this.report("focus");
  }
  release(): void {}
  set_auto_grow(): void {}
}

export const InputState = Field;
export const TextareaState = Field;

/** What the person sees in a field: its text, else its placeholder. */
const field = (type: string) => ({ new: (state: Field) => element(type, state).child(state.value() || state.placeholder) });
export const Input = field("Input");
export const Textarea = field("Textarea");

export class ScrollHandle {
  static new = () => new ScrollHandle();
  /** The row that was last scrolled into view. */
  shown: number | null = null;
  scroll_to_item(index: number): void {
    this.shown = index;
  }
  release(): void {}
}

export const v_flex = () => element("v_flex");
export const h_flex = () => element("h_flex");
export const Popup = { new: (id: string, trigger: any) => element("Popup").id(id).trigger(trigger) };
export const Popover = { new: (id: string) => element("Popover").id(id) };
export const Scrollbar = { horizontal: (id: string) => element("Scrollbar").id(id) };
export const TextView = { markdown: (id: string, text: string) => element("TextView").id(id).child(text) };
