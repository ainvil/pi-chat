// What a view draws, as a person finds it: by what it says. Clicks and keys reach the handlers that they reach in Herdr.
import { app } from "./app.ts";
import type { Binding } from "./app.ts";
import { cx } from "./context.ts";
import { Element, textOf, unwrap, walk } from "./element.ts";
import { Field } from "./gpui-base.ts";

type Found = { el: Element; around: Element[] };

export class Screen {
  private root: any;

  constructor(drawn: any) {
    this.root = unwrap(drawn);
  }

  get text(): string {
    return textOf(this.root);
  }

  read(el: Element): string {
    return textOf(el);
  }

  /** Every element that `test` accepts, outermost first. */
  all(test: (el: Element) => boolean): Found[] {
    return [...walk(this.root)].flatMap(({ el, around }) => (el instanceof Element && test(el) ? [{ el, around }] : []));
  }

  /** The one element with a handler for `event` that says `label`, has it as its tooltip, or has it as its id ("#send"). */
  private find(label: string, event: string): Found {
    const says = (el: Element) => (label.startsWith("#") ? el.props.id === label.slice(1) : el.props.tooltip === label || textOf(el) === label);
    const found = this.all((el) => event in el.handlers && says(el));
    if (found.length === 1) return found[0]!;
    throw new Error(`${found.length} elements with ${event} for ${JSON.stringify(label)} on a screen that says: ${this.text}`);
  }

  has(label: string): boolean {
    return this.all((el) => "on_click" in el.handlers && (el.props.tooltip === label || textOf(el) === label)).length > 0;
  }

  /** A click. What closes on a press elsewhere, such as a menu, hears of it first. */
  click(label: string, event: object = {}): void {
    const found = this.find(label, "on_click");
    for (const { el } of this.all((x) => "on_mouse_down_out" in x.handlers)) {
      if (el !== found.el && !found.around.includes(el)) el.handlers.on_mouse_down_out!({}, cx);
    }
    bubble(found, "on_click", event);
  }

  /** Turns the mouse wheel over an element: up by `dy` points, down if it is negative, and sideways by `dx`. */
  wheel(label: string, dy: number, dx = 0): void {
    bubble(this.find(label, "on_scroll_wheel"), "on_scroll_wheel", { delta: { x: dx, y: dy } });
  }

  clickOutside(label: string): void {
    this.find(label, "on_mouse_down_out").el.handlers.on_mouse_down_out!({}, cx);
  }

  /** Opens what a trigger opens, or closes it (a popover). */
  toggle(id: string): void {
    const { el } = this.find(`#${id}`, "on_open_change");
    el.handlers.on_open_change!(!el.props.open, cx);
  }

  /** Clicks a link to `url` in the first text that can hold one. */
  followLink(url: string): void {
    const [text] = this.all((el) => "on_link_click" in el.handlers);
    if (!text) throw new Error(`no text with links on a screen that says: ${this.text}`);
    text.el.handlers.on_link_click!(url, cx);
  }

  hover(label: string, over: boolean): void {
    this.find(label, "on_hover").el.handlers.on_hover!(over, cx);
  }

  /** The elements from the root to the one that has the keyboard, and the key contexts on the way. */
  private keyboard(): { path: Element[]; contexts: string[] } {
    const [at] = this.all((el) => app.focus !== null && (el.args[0] === app.focus || el.props.track_focus === app.focus));
    if (!at) throw new Error(`nothing has the keyboard on a screen that says: ${this.text}`);
    const path = [...at.around, at.el];
    const contexts = path.flatMap((el) => (el.props.key_context ? [String(el.props.key_context)] : []));
    if (app.focus instanceof Field) contexts.push("Input");
    return { path, contexts };
  }

  /**
   * Presses a key. As in Herdr, the innermost binding takes it; a text field's own keys are bound in the field,
   * before any binding that a mod makes there.
   */
  press(chord: string): void {
    const { path, contexts } = this.keyboard();
    const field = app.focus instanceof Field ? app.focus : null;
    const runs = ({ binding: { action } }: Bound): boolean => {
      const el = path.findLast((x) => `on_action:${action}` in x.handlers);
      el?.handlers[`on_action:${action}`]!({}, cx);
      return Boolean(el);
    };
    const bound = bindingsFor(chord, contexts);
    const inField = bound.filter(({ depth }) => field && depth === contexts.length);
    if (inField.some(runs) || field?.key(chord, path.at(-1)!.type === "Textarea") || bound.slice(inField.length).some(runs)) return;
    path.findLast((x) => "on_key_down" in x.handlers)?.handlers.on_key_down!({ keystroke: chord, key: chord.split("-").at(-1) }, cx);
  }
}

/** Calls a handler, then those of the elements around it, until one stops the event. */
function bubble({ el, around }: Found, name: string, event: object): void {
  app.stopped = false;
  for (const at of [...around, el].reverse()) {
    if (!(name in at.handlers)) continue;
    at.handlers[name]!(event, cx);
    if (app.stopped) return;
  }
}

type Bound = { binding: Binding; depth: number };

/** The bindings for a chord, the one that wins first: the innermost context, then the latest binding (GPUI's keymap.rs). */
function bindingsFor(chord: string, contexts: string[]): Bound[] {
  return app.bindings.map((binding) => ({ binding, depth: spell(binding.keystroke) === spell(chord) ? depthOf(binding.context, contexts) : 0 }))
    .filter(({ depth }) => depth > 0)
    .reverse()
    .sort((a, b) => b.depth - a.depth);
}

/** How deep in `contexts` a binding's context matches: "A > B" is a B anywhere inside an A. 0: it doesn't. */
function depthOf(context: string, contexts: string[]): number {
  const [inner, outer] = context.split(" > ").reverse();
  for (let depth = contexts.length; depth > 0; depth--) {
    if (contexts[depth - 1] === inner && (!outer || contexts.slice(0, depth - 1).includes(outer))) return depth;
  }
  return 0;
}

/** A chord in one spelling, its modifiers in order. */
const spell = (chord: string): string => {
  const keys = chord.toLowerCase().split("-");
  return [...keys.slice(0, -1).sort(), keys.at(-1)].join("-");
};
