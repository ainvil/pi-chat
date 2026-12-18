// The small texts of the chat: times, counts, costs, folders and colors (util.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { NOW } from "./harness.ts";

const { alpha, count, duration, homeRel, mergeSpans, money, relTime, shortPath, spanColor, tildePath, typedText } = await import("../../herdr-app/mods/chat/util.js");

test("durations: short ones in milliseconds or tenths, long ones in minutes and seconds", () => {
  const shown = [null, 0, 850, 1_500, 9_900, 12_300, 60_000, 95_000, 3_600_000].map((ms) => duration(ms));
  assert.deepEqual(shown, ["", "0ms", "850ms", "1.5s", "9.9s", "12s", "1m0s", "1m35s", "60m0s"]);
});

test("durations: no text says 60 seconds, and each is within half a second of the time", () => {
  for (let ms = 1_000; ms < 400_000; ms += 37) {
    const text = duration(ms);
    const [, m = "0", s = ""] = /^(?:(\d+)m)?([\d.]+)s$/.exec(text) ?? [];
    assert.ok(Number(s) < 60, `${ms} ms reads ${text}`);
    assert.ok(Math.abs((Number(m) * 60 + Number(s)) * 1000 - ms) <= 500, `${ms} ms reads ${text}`);
  }
});

test("counts: thousands and millions, and never a thousand thousands", () => {
  const shown = [null, 0, 999, 1_234, 12_345, 999_499, 999_600, 1_234_567].map((n) => count(n));
  assert.deepEqual(shown, ["", "0", "999", "1.2k", "12k", "999k", "1.0M", "1.2M"]);
});

test("costs: cents up to a hundred dollars, whole dollars from there", () => {
  assert.deepEqual([null, 0, 0.004, 0.126, 4.5, 99.99, 1234.5].map((c) => money(c)), ["", "$0.00", "$0.00", "$0.13", "$4.50", "$99.99", "$1235"]);
});

test("times: how long ago within the hour, the time today, the day before that", () => {
  const ago = (ms: number) => relTime(NOW - ms, NOW);
  assert.deepEqual([ago(20_000), ago(60_000), ago(12 * 60_000), ago(3 * 3_600_000), ago(26 * 3_600_000)], ["now", "1m", "12m", "09:00", "14 Jan 10:00"]);
  assert.equal(relTime(null), "");
});

test("folders: home is ~, and a long path keeps its last two parts", () => {
  assert.equal(tildePath("/home/me", "/home/me"), "~");
  assert.equal(tildePath("/home/me/code/app", "/home/me"), "~/code/app");
  assert.equal(tildePath("/home/mechanic/app", "/home/me"), "/home/mechanic/app", "another home that starts the same");
  assert.equal(tildePath("/home/me/code/a-very-long-folder-name/with/more/below", "/home/me"), "…/more/below");
});

test("paths: one inside the chat's folder is shown from there", () => {
  assert.equal(shortPath("/work/src/a.ts", "/work"), "src/a.ts");
  assert.equal(shortPath("/workshop/a.ts", "/work"), "/workshop/a.ts");
  assert.equal(homeRel("/app/data/x.png", "/app/"), "data/x.png");
  assert.equal(homeRel("/elsewhere/x.png", "/app"), null);
});

test("a message as it was typed: its skills' commands first", () => {
  const skills = [{ name: "review", command: "skill:review" }, { name: "release", command: "skill:release" }];
  assert.equal(typedText({ text: "the last commit", skills }), "/skill:review /skill:release the last commit");
  assert.equal(typedText({ text: "", skills: skills.slice(0, 1) }), "/skill:review");
  assert.equal(typedText({ text: "hello" }), "hello");
});

test("colors: a transparent one stays as transparent when it is thinned out", () => {
  assert.equal(alpha("#102030", 0.5), "#10203080");
  assert.equal(alpha("#10203080", 0.5), "#10203040");
  assert.equal(alpha("#102030", 2), "#102030ff");
  assert.equal(alpha(undefined, 0.5), undefined);
});

test("colors: the host's names become the theme's colors", () => {
  const theme = { ansi5: "#555555", foreground: "#ffffff", dim: "#333333" };
  assert.deepEqual(["ansi5", "syn:keyword", "syn:comment", "syn:unheard-of", "#123456", null].map((c) => spanColor(c, theme)),
    ["#555555", "#555555", "#333333", "#ffffff", "#123456", null]);
});

test("code: neighbours that look the same become one run of text, spaces included", () => {
  const spans = [{ text: "const", fg: "syn:keyword" }, { text: " " }, { text: "let", fg: "ansi5" }, { text: " " }, { text: "x" }, { text: "" }, { text: " ", bg: "#111111" }];
  const merged = mergeSpans(spans, { ansi5: "#555555" }, "#ffffff");
  assert.deepEqual(merged.map((s: { text: string }) => s.text), ["const let ", "x", " "]);
  assert.equal(merged.map((s: { text: string }) => s.text).join(""), spans.map((s) => s.text).join(""));
});
