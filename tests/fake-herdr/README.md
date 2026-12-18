# fake-herdr

Stand-ins for what the Herdr app gives a mod, so that the tests of the chat view ([tests/view/](../view/)) run in Node.
Import [register.ts](register.ts) before a mod: it puts them in the place of the modules that exist only in the app.

| file | stands in for |
|---|---|
| [app.ts](app.ts) | the app: a test sets its files, settings, tabs, panes and terminals in `app`, and finds there what the mod asked for |
| [herdr.ts](herdr.ts) | the module `herdr`, each function with the type that Herdr gives it |
| [context.ts](context.ts) | `cx`: timers, redraws, key bindings and the clipboard |
| [element.ts](element.ts), [gpui-kit.ts](gpui-kit.ts), [gpui-base.ts](gpui-base.ts), [gpui-fps.ts](gpui-fps.ts) | what a view draws with: an element is data here, with its children, its settings and its handlers |
| [fs.ts](fs.ts), [os.ts](os.ts), [websocket.ts](websocket.ts) | the app's own versions of these modules |
| [screen.ts](screen.ts) | the person, who finds an element by what it says, clicks it, and presses keys |

## What they do as Herdr does it

- A text field reports an edit after the code that made it is done, and doesn't report `set_value()`.
- A key goes to the innermost binding for it, and among those to the latest one.
  So a text field's own keys lose to what a mod binds in the field, and win over what it binds around it.
- A click goes outward from the element, until a handler calls `cx.stop_propagation()`.
- The call `cx.bind_keys()` refuses a whole list if it can't read one of the chords.
- Nobody can write the layout document if it changed since they read it.
- A view is drawn again only once it called `cx.notify()`, or once something changed that the app tells it, such as the tabs.
  The `screen` of a chat in [harness.ts](../view/harness.ts) sees to that.

If a test needs something that is missing here, look up how [Herdr](https://github.com/herdrdev/herdr-app) does it, and do the same.
A stand-in that does what the mod expects proves nothing.

## What they can't do

- There is no layout: a test sets the size of the chat, and most parts in it report the same height.
  So no test here notices text that is cut off, or two things on top of each other.
- An element takes any method, also one that Herdr doesn't have.
  The type check finds those ([herdr-app/types/](../../herdr-app/types/)).
