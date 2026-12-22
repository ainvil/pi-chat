// File paths in an answer's inline code, as links (visual-v2.md §6 "Paths in an answer"). An agent often
// names a file as `host/sessions.ts:107`: the text that is drawn holds a Markdown link around that code, which
// a click hands to main.js openLink() as any link. Nothing is looked up before the click.

// A path ends in one of these. Those that are more often the end of a name in code are left out (process.env, console.log).
const EXTENSIONS = new Set(("adoc astro bash bat bib c cc cfg cjs clj cmake conf cpp cs css csv cts cxx dart diff ex exs fish fs go gql gradle graphql "
  + "h hbs hh hpp hs htm html hxx ini ipynb java jl js json json5 jsonc jsonl jsx kt kts less lua m md mdx mjs ml mm mts nix nu patch php pl plist "
  + "po prisma properties proto ps1 py pyi qmd r rb rmd rs rst s sass scala scss sh sql svelte svg swift tex tf toml ts tsv tsx txt vim vue xml yaml yml zig zsh").split(" "));

// Letters, digits and the few signs of a file name; then a line, if any: :12, :12:3, :12-20, #L12 or #L12-L20.
const PATH = /^(?:~\/|\/)?(?:[\p{L}\p{N}_@.+()[\]-]+\/)*[\p{L}\p{N}_@.+()[\]-]+\.([a-z][a-z\d]*)(?::\d+(?:[:-]\d+)?|#L\d+(?:-L?\d+)?)?$/iu;

// Whether inline code names a file.
export function isPath(code) {
  const m = PATH.exec(code);
  return m !== null && EXTENSIONS.has(m[1].toLowerCase());
}

// Also for rich.js mdChunks(), which has to see the same blocks: a line that opens a code block, whether a line closes
// the one that `fence` opened, and a link's address given by name.
export const FENCE = /^\s*(`{3,}|~{3,})/;
export const REFDEF = /^ {0,3}\[[^\]]+\]:\s/m;
export function closesFence(line, fence) {
  const f = FENCE.exec(line);
  return f !== null && f[1][0] === fence[0] && f[1].length >= fence.length && !line.trim().slice(f[1].length).trim();
}

const LIST = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s+|$)/;
const QUOTE = /^(?: {0,3}> ?)+/;
const ALONE = /^\s*(?:#{1,6}\s|\|)/; // a heading or a table's row: code doesn't go on in the next line

// Markdown with each inline code that names a file made a link to it: `a.ts:3` → [`a.ts:3`](<a.ts:3>).
// Code blocks and links stay as they are.
export function linkPaths(text) {
  let out = "", at = 0;
  for (const { start, end, address } of pathSpans(text)) {
    out += `${text.slice(at, start)}[${text.slice(start, end)}${address}`;
    at = end;
  }
  return out + text.slice(at);
}

// A range of linkPaths(text), such as what the person selected, as the range of `text` that it shows.
export function unlinkedRange(text, { start, end }) {
  const spans = pathSpans(text);
  const place = (pos) => {
    let added = 0; // by the links before `pos`
    for (const s of spans) {
      if (pos <= s.start + added) break;
      added += 1; // the "["
      if (pos <= s.end + added) return Math.max(s.start, pos - added);
      added += s.address.length;
      if (pos < s.end + added) return s.end;
    }
    return pos - added;
  };
  return { start: place(start), end: place(end) };
}

// The inline codes in Markdown that name a file: where each starts and ends, and what a link has after it.
function pathSpans(text) {
  if (!text.includes("`")) return [];
  const refs = REFDEF.test(text);
  const spans = [];
  let at = 0, from = 0; // where the line starts, and where `para` does
  let para = []; // the lines that one inline code can span
  let fence = null, blank = true, indented = false;
  let lists = []; // the columns at which the open list items' text starts
  const flush = () => { if (para.length) spans.push(...spansIn(para.join("\n"), from, refs)); para = []; };
  for (const line of text.split("\n")) {
    const start = at;
    at += line.length + 1;
    const body = line.replace(QUOTE, "").replace(/\t/g, "    ");
    if (fence) {
      if (closesFence(body, fence)) fence = null;
      continue;
    }
    if (!body.trim()) {
      flush();
      blank = true;
      continue;
    }
    const indent = body.search(/\S/);
    const item = LIST.exec(body);
    if (blank || item) lists = lists.filter((col) => col <= indent);
    indented = (blank || indented) && indent >= (lists.at(-1) ?? 0) + 4;
    blank = false;
    if (indented) continue;
    const f = FENCE.exec(body);
    if (f && !(f[1][0] === "`" && body.trim().slice(f[1].length).includes("`"))) {
      flush();
      fence = f[1];
      continue;
    }
    const alone = ALONE.test(body);
    if (item || alone) flush();
    if (item) lists.push(item[0].length);
    if (!para.length) from = start;
    para.push(line);
    if (alone) flush();
  }
  flush();
  return spans;
}

// Those in one paragraph, which starts at `offset`. With `refs`, the text defines links by name, so [`a.ts`] may be one.
function spansIn(text, offset, refs) {
  const found = [];
  const open = []; // where each [ stands
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") i++;
    else if (ch === "[") open.push(i);
    else if (ch === "]" && open.length) {
      const from = open.pop();
      const next = text[i + 1];
      if (next !== "(" && next !== "[" && !refs) continue;
      while (found.length && found.at(-1).start > offset + from) found.pop(); // a link already
      if (next === "(") i = Math.max(i, text.indexOf(")", i)); // its address
    } else if (ch === "`") {
      const ticks = /^`+/.exec(text.slice(i))[0].length;
      let end = i + ticks;
      for (;;) {
        end = text.indexOf("`", end);
        if (end < 0) break;
        const run = /^`+/.exec(text.slice(end))[0].length;
        if (run === ticks) break;
        end += run;
      }
      if (end < 0) i += ticks - 1; // no closing ticks: they are text
      else {
        const path = text.slice(i + ticks, end).trim();
        if (isPath(path)) found.push({ start: offset + i, end: offset + end + ticks, address: `](<${path}>)` });
        i = end + ticks - 1;
      }
    }
  }
  return found;
}
