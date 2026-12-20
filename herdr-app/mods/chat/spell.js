// Autocorrect's choice of a word (issue #140): what the composer corrects a
// misspelled word to, and which words it leaves alone. No model call.
//
// The word list (words-en.txt) is SymSpell's English frequency dictionary
// (MIT, see words-en.LICENSE), one word per line, the most frequent first.
// The line is the word's rank, which stands in for its frequency.
// The words the person has sent are known too (words.txt in the data folder),
// so that a project's own names are corrected at most once.

import { appHome, readTextFile, writeTextFile } from "herdr";
import { MOD, stateDir } from "./util.js";

const LETTERS = "abcdefghijklmnopqrstuvwxyz'";

/** The word list's text as word → rank (0: the most frequent). */
export function parseWords(text) {
  const ranks = new Map();
  for (const w of text.split("\n")) if (w && !ranks.has(w)) ranks.set(w, ranks.size);
  return ranks;
}

/** Each string one edit from `w`: a letter left out, put in, changed, or two neighbours swapped. */
function edits(w) {
  const out = new Set();
  for (let i = 0; i <= w.length; i++) {
    const a = w.slice(0, i);
    const b = w.slice(i);
    if (b) out.add(a + b.slice(1));
    if (b.length > 1) out.add(a + b[1] + b[0] + b.slice(2));
    for (const c of LETTERS) {
      if (b) out.add(a + c + b.slice(1));
      out.add(a + c + b);
    }
  }
  out.delete(w);
  return out;
}

// The most frequent word one edit away is taken only if the next is at least this many times rarer.
// Ranks stand in for frequencies, as frequency falls about as 1/rank (Zipf).
export const MARGIN = 20;
// Shorter words have too many neighbours one edit away to guess from.
export const MIN_LENGTH = 3;

// British spellings the list lacks, as the American one that it has: colour, centre, analyse, organisation, travelled,
// catalogue, licence. Only "our" can be anywhere in the word: the rest end it, so that a typo such as "usefull" or
// "untill" is no British spelling.
/** @type {[RegExp, string][]} */
const BRITISH = [[/our/g, "or"], [/(t|b)re(s|d)?$/g, "$1er$2"], [/ys(e|ed|es|ing)$/g, "yz$1"],
  [/is(e|ed|es|ing|ation|ations|er|ers)$/g, "iz$1"], [/ll(ed|ing|er|ers|or|ors)$/g, "l$1"], [/ogue(s)?$/g, "og$1"], [/ence(s)?$/g, "ense$1"]];

/** Whether `w`, in lower case, is a word: in the list or `known`, a British spelling of one, or one with 's, 'd, 'll and so on after it. */
export function isWord(w, ranks, known = new Set()) {
  if (ranks.has(w) || known.has(w)) return true;
  const stem = w.split("'")[0];
  if (stem !== w && stem && (ranks.has(stem) || known.has(stem))) return true;
  for (const [gb, us] of BRITISH) {
    for (const m of w.matchAll(gb)) if (ranks.has(w.slice(0, m.index) + m[0].replace(new RegExp(gb.source), us) + w.slice(m.index + m[0].length))) return true;
  }
  return false;
}

/**
 * The word that ends where `end` is in `text`, as {start, end, word}, or null
 * where no word ends or the word is never corrected: in code (between
 * backticks or in a code block), or a token that is more than letters, such
 * as a path, a URL, a `/` command, or a name with digits, underscores or
 * capitals inside. Brackets, quotes and punctuation around the word are no part of it.
 */
export function wordBefore(text, end) {
  let start = end;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  const w = bare(text.slice(start, end));
  if (!w) return null;
  const before = text.slice(0, start + w.at);
  if ((before.split("```").length - 1) % 2) return null;
  const line = before.slice(before.lastIndexOf("\n") + 1).replaceAll("```", "");
  if ((line.split("`").length - 1) % 2) return null;
  return { start: start + w.at, end: start + w.at + w.word.length, word: w.word };
}

// The word in a token without spaces, without the brackets, quotes and punctuation around it, and where it starts in
// the token; null if the rest is more than letters.
function bare(token) {
  const m = /^[(\[{"']*([A-Za-z][a-z']*?)[.,;:!?)\]}"']*$/.exec(token);
  const word = m?.[1];
  return word ? { word, at: token.indexOf(word) } : null;
}

/** The words in `text` that autocorrect would look at, in lower case: wordBefore() at each space, in one pass. */
export function wordsIn(text) {
  const out = new Set();
  let fences = 0; // the ``` so far
  let ticks = 0; // the other backticks on the line so far
  let start = -1; // where the token being read starts
  let code = false; // whether it starts in code
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === undefined || /\s/.test(c)) {
      const w = start >= 0 && !code && bare(text.slice(start, i));
      if (w) out.add(w.word.toLowerCase());
      start = -1;
      if (c === "\n") ticks = 0;
      continue;
    }
    if (start < 0) {
      start = i;
      code = Boolean(fences % 2 || ticks % 2);
    }
    if (text.startsWith("```", i)) {
      fences++;
      i += 2;
    } else if (c === "`") ticks++;
  }
  return out;
}

/** The words that the person has sent and the list lacks, one per line. */
export const sentWordsPath = () => `${stateDir()}/words.txt`;
const lines = (text) => new Set((text ?? "").split("\n").filter(Boolean));

let lexicon = null; // {ranks, known}
let loading = null;

/** The word list and the words the person has sent, or null until they are read (the first call starts that, and `log`s a failure). */
export function getLexicon(log = (_m) => {}) {
  loading ??= (async () => {
    const text = await readTextFile(`${appHome()}/mods/${MOD}/words-en.txt`);
    if (!text) return log("autocorrect: no word list (words-en.txt)");
    lexicon = { ranks: parseWords(text), known: lines(await readTextFile(sentWordsPath())) };
  })().catch((e) => log(`autocorrect: can't read the words: ${e?.message ?? e}`));
  return lexicon;
}

/** Adds the words of a sent message that the list lacks to the known words, and to words.txt for the next chats. */
export async function rememberWords(text, log = (_m) => {}) {
  const lex = lexicon;
  if (!lex) return;
  const fresh = [...wordsIn(text)].filter((w) => !isWord(w, lex.ranks, lex.known));
  if (!fresh.length) return;
  for (const w of fresh) lex.known.add(w);
  // Another chat may write the file at the same time: writeTextFile refuses a stale `old`, so read it again.
  let error = null;
  for (let tries = 0; tries < 3; tries++) {
    try {
      const old = await readTextFile(sentWordsPath());
      const saved = lines(old);
      for (const w of saved) lex.known.add(w);
      const add = fresh.filter((w) => !saved.has(w));
      if (!add.length) return;
      await writeTextFile(sentWordsPath(), [...saved, ...add].join("\n") + "\n", old);
      return;
    } catch (e) {
      error = e;
    }
  }
  log(`autocorrect: can't save the sent words to ${sentWordsPath()}: ${error?.message ?? error}`);
}

/**
 * The word that `typed` is a misspelling of, or null: `typed` is a word the
 * list or `known` holds, no word is one edit away, or two are and neither is
 * far more frequent. A capitalized word gets a capitalized correction.
 * The ranks are parseWords()'s, and `known` holds words in lower case that are never corrected.
 */
export function correction(typed, ranks, known = new Set()) {
  if (typed.length < MIN_LENGTH || !/^[A-Za-z][a-z']*$/.test(typed)) return null;
  const w = typed.toLowerCase();
  if (isWord(w, ranks, known)) return null;
  let best = null;
  let next = Infinity;
  for (const e of edits(w)) {
    const r = ranks.get(e);
    if (r === undefined) continue;
    if (best === null || r < ranks.get(best)) {
      next = best === null ? next : ranks.get(best);
      best = e;
    } else if (r < next) next = r;
  }
  if (best === null || (next !== Infinity && next + 1 < MARGIN * (ranks.get(best) + 1))) return null;
  return typed[0] === w[0] ? best : best[0].toUpperCase() + best.slice(1);
}
