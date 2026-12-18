// The type check of the mods (herdr-app/tsconfig.json) needs the types of the Herdr that they run in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("the types are those of the Herdr version that the app tests run", () => {
  const [, version] = /^ARG HERDR_APP=(\S+)/m.exec(read("tests/box/Dockerfile"))!;
  assert.equal(read("herdr-app/types/VERSION").trim(), version, "run herdr-app/types/update.sh");
});
