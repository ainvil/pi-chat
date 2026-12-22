// `@file` search: git ls-files (else a bounded walk), cached 30 s, fuzzy-ranked.
// Also the files that a path in an answer can mean (`find`), from the same list, read anew.
import { execFile } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { agentPath } from "./workdir.ts";

const MAX_FILES = 50_000;
const SKIP = new Set([".git", "node_modules", ".hg", ".svn", "dist", "build", "target", ".next", ".cache", "__pycache__", ".venv"]);

function gitFiles(cwd: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile("git", ["ls-files", "-z", "-co", "--exclude-standard"], { cwd, maxBuffer: 64 * 1024 * 1024, timeout: 10_000 }, (err, stdout) => {
      if (err) resolve(null);
      else resolve(stdout.split("\0").filter(Boolean).slice(0, MAX_FILES));
    });
  });
}

function walk(cwd: string): string[] {
  const out: string[] = [];
  const stack = [""];
  while (stack.length && out.length < MAX_FILES) {
    const rel = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(join(cwd, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) stack.push(p);
      } else if (e.isFile()) {
        out.push(p);
        if (out.length >= MAX_FILES) break;
      }
    }
  }
  return out;
}

/** Subsequence score: higher is better; -1 = no match. */
export function fuzzyScore(path: string, query: string): number {
  if (!query) return 1;
  const p = path.toLowerCase();
  const q = query.toLowerCase();
  const base = p.slice(p.lastIndexOf("/") + 1);
  let score = 0;
  if (base === q) score += 1000;
  else if (base.startsWith(q)) score += 600;
  else if (base.includes(q)) score += 400;
  else if (p.includes(q)) score += 200;
  let pi = 0;
  let run = 0;
  for (const ch of q) {
    const at = p.indexOf(ch, pi);
    if (at < 0) return -1;
    run = at === pi ? run + 1 : 0;
    score += 1 + run * 2;
    if (at === 0 || p[at - 1] === "/" || p[at - 1] === "-" || p[at - 1] === "_" || p[at - 1] === ".") score += 5;
    pi = at + 1;
  }
  return score - path.length * 0.05;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export class FileIndex {
  private cwd: string;
  private files: string[] | null = null;
  private at = 0;
  private loading: Promise<string[]> | null = null;

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  private async list(): Promise<string[]> {
    if (this.files && Date.now() - this.at < 30_000) return this.files;
    // Serve stale results while refreshing.
    const loading = this.load();
    return this.files ?? loading;
  }

  private load(): Promise<string[]> {
    if (!this.loading) {
      this.loading = (async () => {
        const files = (await gitFiles(this.cwd)) ?? walk(this.cwd);
        this.files = files;
        this.at = Date.now();
        this.loading = null;
        return files;
      })();
    }
    return this.loading;
  }

  /**
   * The files that a path in an answer can mean, absolute: the one at that path, else those whose path ends in it.
   * The agent read or changed the files in `touched`, absolute too. If exactly one of them matches, it is meant;
   * if several do, they come first. They also count if the list lacks them, as it lacks a file that git ignores.
   * With `partial`, the folder holds more files than the list, so there may be other matches.
   */
  async find(path: string, touched: string[], limit = 500): Promise<{ files: string[]; partial: boolean }> {
    const exact = agentPath(this.cwd, path);
    if (isFile(exact)) return { files: [exact], partial: false };
    const end = `/${normalize(path).replace(/^(?:\.{0,2}\/)+/, "")}`;
    const matches = (files: string[]) => [...new Set(files)].filter((f) => f.endsWith(end) && isFile(f));
    const known = matches(touched);
    if (known.length === 1) return { files: known, partial: false };
    // Read anew: the agent may have just made the file.
    const all = await this.load();
    const listed = matches(all.map((f) => join(this.cwd, f)));
    listed.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
    return { files: [...new Set([...known, ...listed])].slice(0, limit), partial: all.length >= MAX_FILES };
  }

  async search(query: string, limit = 50): Promise<string[]> {
    const files = await this.list();
    const q = query.trim();
    const scored: [number, string][] = [];
    for (const f of files) {
      const s = fuzzyScore(f, q);
      if (s >= 0) scored.push([s, f]);
    }
    scored.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]));
    return scored.slice(0, Math.max(1, Math.min(limit, 500))).map((x) => x[1]);
  }
}
