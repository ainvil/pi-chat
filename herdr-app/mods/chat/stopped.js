// Views whose render() the app stopped.
//
// The app stops a script that runs too long, which happens on a busy machine. In place of a view whose render() it
// stopped, it shows an error card until something asks for that view again. The stop does not reach a `catch`, so
// a view says when its render() begins and when it ends. One that began and didn't end was stopped, or threw.
//
// The chat's tick draws those views again. The machine may still be busy, so the pause doubles after each try, up to
// PAUSE_MAX_MS. There is no last try: a machine can be busy for longer than any number of them.

import { message } from "./util.js";

const PAUSE_MS = 1000, PAUSE_MAX_MS = 30_000;

export class Stopped {
  // The function redraw(key, cx) asks the app to draw a view again, and returns false if the view is gone.
  constructor(redraw, log) {
    this.redraw = redraw;
    this.log = log;
    this.views = new Map(); // a view's key → {tries, at}: how often it was asked for, and when it may be again
  }

  // A view's render() began, or came to its end.
  began(key) {
    if (!this.views.has(key)) this.views.set(key, { tries: 0, at: 0 });
  }

  ended(key) {
    this.views.delete(key);
  }

  // Never runs during a render(), so each view that it finds here was stopped, or threw.
  retry(cx) {
    const now = Date.now();
    for (const [key, v] of this.views) {
      if (now < v.at) continue;
      if (!v.tries) this.log(`${key} wasn't drawn to its end: again`);
      v.at = now + Math.min(PAUSE_MAX_MS, PAUSE_MS * 2 ** v.tries++);
      try {
        if (!this.redraw(key, cx)) this.views.delete(key);
      } catch (e) { // Herdr sometimes says that a view is gone when it isn't (main.js giveMap)
        this.log(`${key}: ${message(e)}`);
      }
    }
  }
}
