// Gives the mods stand-ins for the modules that exist only inside the Herdr app.
// Import this file before the first `await import()` of a mod.
import { registerHooks } from "node:module";
import { app } from "./app.ts";

const ANYWHERE = new Set(["herdr", "gpui-base", "gpui-kit", "gpui-fps", "websocket"]);
// Node has these too, with other contents: the app's "os" says "macos", and its "fs/promises" has fewer functions.
const IN_MODS = new Map([["os", "os"], ["fs/promises", "fs"]]);

registerHooks({
  resolve(specifier, context, next) {
    const file = ANYWHERE.has(specifier) ? specifier : context.parentURL?.includes("/herdr-app/mods/") ? IN_MODS.get(specifier) : undefined;
    // Each release's view is a copy of its own (herdr-app/mods/launcher/main.js): here, this checkout's under the name of the release.
    const view = /^\.\/\.views\/([^/]+)\/main\.js$/.exec(specifier);
    if (view) return { url: new URL(`../../herdr-app/mods/chat/main.js?release=${view[1]}`, import.meta.url).href, shortCircuit: true };
    const release = context.parentURL?.match(/\/mods\/chat\/.*\?release=.*$/) && context.parentURL.split("?")[1];
    if (release && specifier.startsWith("./")) return { url: `${new URL(specifier, context.parentURL).href}?${release}`, shortCircuit: true };
    return file ? { url: new URL(`./${file}.ts`, import.meta.url).href, shortCircuit: true } : next(specifier, context);
  },
});

// What the app has instead of Node's localStorage: kept for the next chats, like app.shared.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (key: string) => app.storage.get(key) ?? null, setItem: (key: string, text: string) => void app.storage.set(key, text) },
});
