// Pictures: pasted, dropped, and the ones in the conversation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, app, later, openChat, pass, refuse, settle, tool, user } from "./harness.ts";

const SAVED = `${app.appHome}/data/pi-chat/attachments/c-1/1.png`;

test("paste: the picture shows as it is saved, and the message waits for its file", async () => {
  const saved = later();
  const chat = await openChat({ answers: { clipboard_image: saved.reply } });
  await chat.paste();
  assert.equal(chat.screen.all((el) => el.props.tooltip === "Attaching…").length, 1);
  await chat.type("see this");
  await chat.press("enter");
  assert.match(chat.text, /Attaching the image…/);
  assert.equal(chat.typed, "see this");

  saved.give({ path: SAVED, size: { w: 640, h: 480 } });
  await settle();
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "see this", images: [SAVED], mode: "auto" }]);
});

test("paste: a clipboard without a picture says so, and leaves no trace", async () => {
  const chat = await openChat();
  await chat.paste();
  assert.match(chat.text, /The clipboard has no image/);
  chat.host.answers.clipboard_image = refuse("install wl-paste or xclip");
  await chat.paste();
  assert.match(chat.text, /install wl-paste or xclip/);
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), []);
});

test("paste: Ctrl+Shift+V puts the clipboard's text in, or its picture if it has no text", async () => {
  const chat = await openChat({ answers: { clipboard_image: { path: SAVED, size: null } } });
  app.clipboard = "some text";
  await chat.press("ctrl-shift-v");
  assert.equal(chat.typed, "some text");
  app.clipboard = null;
  await chat.press("ctrl-shift-v");
  assert.equal(chat.host.requests("clipboard_image").length, 1);
});

test("paste: a chat on a server says that only the Mac app can paste a picture there", async () => {
  const chat = await openChat({ server: "box" });
  await chat.paste();
  assert.match(chat.text, /Only the Mac app can paste an image into a chat on box\. Drop the image's file instead\./);
  assert.deepEqual(chat.host.requests("clipboard_image"), []);
});

test("drop: a picture is attached, and any other file is named from the chat's folder", async () => {
  const chat = await openChat({ answers: { attach_image: ({ path }: { path: string }) => ({ path: path.replace("/home/me", "/copies"), size: null }) } });
  await chat.type("look at");
  await chat.drop("/work/src/a.ts", "/home/me/shot.PNG", "/etc/hosts");
  assert.equal(chat.typed, "look at @src/a.ts @/etc/hosts ");
  await chat.press("enter");
  assert.deepEqual(chat.host.requests("send"), [{ text: "look at @src/a.ts @/etc/hosts", images: ["/copies/shot.PNG"], mode: "auto" }]);
});

test("a picture taken off again: the host drops its file, also when it arrives only then", async () => {
  const saved = later();
  const chat = await openChat({ answers: { attach_image: { path: "/copies/a.png" }, clipboard_image: saved.reply } });
  await chat.drop("/home/me/a.png");
  await chat.click("#chip-x-0");
  await chat.paste();
  await chat.click("#chip-x-0");
  saved.give({ path: SAVED });
  await settle();
  assert.deepEqual(chat.host.requests("detach_image"), [{ path: "/copies/a.png" }, { path: SAVED }]);
});

test("in the conversation: a click opens a picture larger, one outside the app's folder only by name", async () => {
  const chat = await openChat({ items: [user("look", { images: 2, imagePaths: [SAVED, "/elsewhere/b.png"], imageSizes: [{ w: 800, h: 400 }, null] })] });
  const [picture] = chat.screen.all((el) => el.type === "image");
  assert.deepEqual([picture!.el.props.w, picture!.el.props.h], [320, 160], "at most 320 px wide, in its own proportions");
  await chat.click(`#img-${chat.host.items[0]!.id}-0`);
  assert.deepEqual(app.overlays.map((o) => o.spec.props.viewer.path), ["data/pi-chat/attachments/c-1/1.png"]);
  await chat.click("b.png");
  assert.match(chat.text, /Can't show a file outside the app's folder/);
});

test("in the conversation: a tool's pictures show in its card", async () => {
  const chat = await openChat({ items: [user("go"), tool("shot", { images: [SAVED], imageSizes: [{ w: 100, h: 100 }] }), answer("ok")] });
  assert.equal(chat.screen.all((el) => el.type === "image").length, 1);
});

test("in the conversation: a diagram is drawn at its own size, once that was read", async () => {
  const svg = `${app.appHome}/data/pi-chat/mermaid/1.svg`;
  app.files.set(svg, '<svg viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg"></svg>');
  const chat = await openChat({ items: [user("draw"), answer("x", { blocks: [{ type: "mermaid", source: "graph TD", open: false, svg }] })] });
  void chat.text;
  await pass(500);
  const [picture] = chat.screen.all((el) => el.type === "image");
  assert.deepEqual([picture!.el.props.w, picture!.el.props.h], [400, 200]);
});
