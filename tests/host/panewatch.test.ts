// A chat's host ends with its chat's pane (host/panewatch.ts): it reads the Herdr app's layout document from herdr-core.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost, sleep, ROOT } from "./harness.ts";
import type { Host } from "./harness.ts";

const CHAT = { id: "p1", content: { mod: "pi-chat", props: { chat: "c-test" } } };
const HOST = { id: "p2", hidden: true, content: { terminal: "t7" } };
const SHELL = { id: "p3", content: { terminal: "t1" } };

type Tab = { h: Host; asked: unknown[]; panes: (...panes: object[]) => void; logged: (re: RegExp) => Promise<void> };

/**
 * A host in terminal t7 with these labels. A test sets what the chat's tab holds with `panes`; `asked` is what the host asked the app to do.
 * With `server`, the host runs as on a server: without --app-home.
 */
async function inTab(name: string, labels: Record<string, string>, run: (t: Tab) => Promise<void>, server = false): Promise<void> {
  // A short name: a socket's path can't be longer than 103 characters on macOS.
  const appHome = realpathSync(mkdtempSync(join(tmpdir(), "pich-")));
  const hc = join(appHome, "hc"), doc = join(hc, "doc.json");
  mkdirSync(hc);
  const panes = (...children: object[]) => {
    writeFileSync(`${doc}.tmp`, JSON.stringify({ spaces: [{ id: "s1", tabs: [{ id: "tab1", root: { id: "n0", children } }] }] }));
    renameSync(`${doc}.tmp`, doc);
  };
  writeFileSync(join(hc, "t7.json"), JSON.stringify({ state: "live", labels }));
  panes(CHAT, HOST);
  const asked: unknown[] = [];
  const app = createServer((s) => s.on("data", (d) => (asked.push(JSON.parse(String(d))), s.write("{}\n")))).listen(join(appHome, "herdr-app.sock"));
  // The server closes even if the host doesn't start: an open server keeps `npm test` from ending.
  let h: Host | undefined;
  try {
    const host = (h = await startHost({ name, appHome: server ? undefined : appHome, env: { HC_TERMINAL_ID: "t7", HERDR_CHAT_HC: join(ROOT, "tests", "fake-hc", "hc.mjs"), FAKE_HC_DIR: hc } }));
    const logged = async (re: RegExp) => {
      const log = () => readFileSync(join(host.stateDir, "logs", `${host.chat}.log`), "utf8");
      for (const t0 = Date.now(); !re.test(log()); await sleep(20)) if (Date.now() - t0 > 5000) throw new Error(`the host's log never matched ${re}:\n${log()}`);
    };
    await run({ h: host, asked, panes, logged });
  } finally {
    await h?.stop();
    app.close();
  }
}

test("pane watch: when the chat's pane closes, its host has the app close the tab, then ends", async () => {
  await inTab("pane-tab", { "pi-chat.chat": "c-test" }, async ({ h, asked, panes, logged }) => {
    await logged(/pane watch: .* armed/);
    panes(HOST);
    assert.equal(await h.exited, 0);
    assert.deepEqual(asked, [{ do: "tab.close", args: { id: "tab1", confirmed: true } }]);
    assert.equal(h.registry?.pid, null);
  });
});

test("pane watch: with another pane in the tab, the host has the app close only its own hidden pane", async () => {
  await inTab("pane-split", { "pi-chat.chat": "c-test" }, async ({ h, asked, panes, logged }) => {
    await logged(/pane watch: .* armed/);
    panes(HOST, SHELL);
    assert.equal(await h.exited, 0);
    assert.deepEqual(asked, [{ do: "pane.close", args: { pane: "p2" } }]);
  });
});

test("pane watch: a host that no chat started (its terminal hasn't the chat's label) stays when the pane closes", async () => {
  await inTab("pane-by-hand", { "pi-chat.chat": "c-other" }, async ({ h, asked, panes, logged }) => {
    await logged(/pane watch: a host that no chat started: off/);
    panes(HOST);
    await sleep(300); // the stand-in core reports a change within 50 ms
    assert.equal(h.exitCode, null);
    assert.deepEqual(asked, []);
  });
});

test("pane watch: a host on a server (no --app-home) ends when the chat's pane closes, and asks the app nothing", async () => {
  await inTab("pane-server", { "pi-chat.chat": "c-test" }, async ({ h, asked, panes, logged }) => {
    await logged(/pane watch: .* armed/);
    panes(HOST);
    assert.equal(await h.exited, 0);
    assert.deepEqual(asked, []);
    assert.equal(h.registry?.pid, null);
  }, true);
});
