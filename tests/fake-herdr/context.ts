// The context (`cx`) that Herdr gives to a view and to its handlers. Its timers are Node's, so a test can move the clock.
import { app } from "./app.ts";
import type { Binding } from "./app.ts";
import { Entity } from "./element.ts";

type Cancel = { cancel: () => void };
type Task = (context: any) => unknown;
const MODIFIERS = new Set(["cmd", "ctrl", "alt", "shift", "fn", "super", "win", "secondary"]);

export const cx = {
  notify(target?: Entity): void {
    target?.redraw();
    app.redraws++;
  },
  spawn(body: Task): Cancel {
    void Promise.resolve().then(() => body(cx));
    return { cancel() {} };
  },
  sleep: (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
  timer: {
    after(ms: number, fire: Task): Cancel {
      const timer = setTimeout(() => fire(cx), ms);
      return { cancel: () => clearTimeout(timer) };
    },
    every(ms: number, fire: Task): Cancel {
      // Like Herdr's, it fires once after a jump of the clock. Node's mocked setInterval fires for each interval missed.
      let timer: ReturnType<typeof setTimeout>;
      const again = () => {
        timer = setTimeout(() => {
          again();
          fire(cx);
        }, ms);
      };
      again();
      return { cancel: () => clearTimeout(timer) };
    },
  },
  /** Like Herdr's, it refuses the whole list for one chord that it can't read. */
  bind_keys(list: Binding[]): number {
    for (const { keystroke } of list) {
      const unknown = keystroke.split(/[- ]/).slice(0, -1).find((m) => m && !MODIFIERS.has(m));
      if (unknown) throw new Error(`Invalid keystroke "${keystroke}"`);
    }
    return app.bindings.push(...list);
  },
  focus_handle() {
    const handle = { focus: () => void (app.focus = handle), is_focused: () => app.focus === handle };
    return handle;
  },
  new: (View: new () => any, props?: unknown): Entity => new Entity(new View(), props, cx),
  stop_propagation(): void {
    app.stopped = true;
  },
  open_url(url: string): void {
    app.opened.push(url);
  },
  read_from_clipboard: (): string | undefined => app.clipboard ?? undefined,
  write_to_clipboard(text: string): void {
    app.clipboard = text;
  },
};
