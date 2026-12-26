// The elements that a view draws, kept as data that a test can read.
import { app } from "./app.ts";

type Handler = (event: any, cx: any) => unknown;
type Child = Element | Entity | string | number | null | undefined;

/** A handler named by its first argument: on_action("pichat_enter", …), on_mouse_down("left", …). */
const NAMED = new Set(["on_action", "on_mouse_down", "on_mouse_up"]);

export class Element {
  readonly type: string;
  /** What the element was made from: an icon's path, a text field's state. */
  readonly args: any[];
  readonly kids: Child[] = [];
  /** The style and the settings, by the name of the call: { id: "send", w: 30, shadow_sm: true }. */
  readonly props: Record<string, any> = {};
  readonly handlers: Record<string, Handler> = {};

  constructor(type: string, args: any[]) {
    this.type = type;
    this.args = args;
  }

  call(name: string, args: any[], self: any): any {
    if (name === "when") return args[0] ? args[1](self) ?? self : self;
    if (name === "child" || name === "trigger") this.kids.push(unwrap(args[0]));
    else if (name === "content") { // of a popup or popover: what it shows over the rest while it is open
      if (this.props.open !== false) this.kids.push(unwrap(args[0]));
    }
    else if (name === "children") this.kids.push(...[...(args[0] ?? [])].map(unwrap));
    else if (name.startsWith("on_")) this.handlers[NAMED.has(name) ? `${name}:${args[0]}` : name] = args.at(-1);
    else this.props[name] = args.length > 1 ? args : args.length ? args[0] : true;
    return self;
  }
}

/**
 * A view inside a view (cx.new). It draws itself each time someone looks at it.
 * If the app stopped its render, it shows an error card until it gets props or `cx.notify(entity)` asks for it.
 */
export class Entity {
  readonly view: any;
  readonly cx: any;
  released = false;
  private card: Child = null;

  constructor(view: any, props: any, cx: any) {
    this.view = view;
    this.cx = cx;
    view.init?.(props, cx);
  }

  set_props(props: any): void {
    this.view.update?.(props, this.cx);
    this.redraw();
  }

  redraw(): void {
    this.card = null;
  }

  release(): void {
    this.released = true;
  }

  draw(): Child {
    if (this.card) return this.card;
    app.stopping = app.stops(this.view);
    try {
      return unwrap(this.view.render(this.cx));
    } catch (e) {
      if (!app.stopping) throw e;
      app.stopping = false;
      return (this.card = unwrap(element("div").child("This view could not be rendered")));
    } finally {
      app.stopping = false;
    }
  }
}

const DATA = Symbol("element");
export const unwrap = (child: any): Child => child?.[DATA] ?? child;

/**
 * An element as a view builds it: any method call is taken, and returns the element again.
 * A method that Herdr doesn't have is taken too. The type check finds those (herdr-app/tsconfig.json).
 */
export function element(type: string, ...args: any[]): any {
  if (app.stopping) throw new Error("interrupted");
  const data = new Element(type, args);
  const self: any = new Proxy({}, {
    get(_target, name) {
      if (name === DATA) return data;
      if (typeof name === "symbol" || name === "then") return undefined;
      return (...callArgs: any[]) => data.call(name, callArgs, self);
    },
  });
  return self;
}

/** An element and everything in it, outermost first, each with the elements around it. */
export function* walk(child: Child, around: Element[] = []): Generator<{ el: Element | string; around: Element[] }> {
  if (child instanceof Entity) yield* walk(child.draw(), around);
  else if (child instanceof Element) {
    yield { el: child, around };
    for (const kid of child.kids) yield* walk(kid, [...around, child]);
  } else if (child != null) yield { el: String(child), around };
}

/** What a person can read in an element, with one space between its parts. */
export function textOf(child: Child): string {
  const parts: string[] = [];
  const read = (at: Child): void => {
    if (at instanceof Entity) read(at.draw());
    else if (at instanceof Element) {
      if (at.props.opacity !== 0) at.kids.forEach(read);
    } else if (at != null) parts.push(String(at));
  };
  read(child);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}
