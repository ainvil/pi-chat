// A link clicked in markdown the chat draws (an answer, a dialog): what it points at.
// Links come from agent output, so only two kinds open: a web page (http/https, the app's own
// opener) and a local file (the editor, as a tool card's path: main.js openFile). Every other
// scheme, and a path on another server (//server/…), is refused.

// → { kind: "web", url } | { kind: "file", path, line } | { kind: "refused", url }
export function linkTarget(url) {
  const raw = String(url ?? "").trim();
  const refused = { kind: "refused", url: raw };
  if (/^https?:\/\/[^/]/i.test(raw)) return { kind: "web", url: raw };
  // The fragment: a line when it's #L12 or #L12-L20 (GitHub style); any other (#install) is dropped.
  const hash = raw.indexOf("#");
  const frag = hash < 0 ? "" : raw.slice(hash + 1);
  let path = hash < 0 ? raw : raw.slice(0, hash);
  let line = /^L(\d+)(?:-L?\d+)?$/i.test(frag) ? Number(/\d+/.exec(frag)[0]) : null;
  if (/^file:/i.test(path)) {
    // Local: file:///p and file://localhost/p. On another server (refused below): file://server/p.
    const m = /^file:(?:\/\/(?:localhost)?)?(\/.*)$/i.exec(path);
    if (!m) return refused;
    path = decode(m[1]);
  } else if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:[:-]\d+)?$)/i.test(path)) {
    // Another scheme (mailto:, javascript:, vscode:…). Not a scheme: main.js:42 (a line).
    return refused;
  }
  if (!path || path.startsWith("//")) return refused;
  // A line, compiler style: :12, :12:3 or :12-20.
  const at = /:(\d+)(?:[:-]\d+)?$/.exec(path);
  if (at) {
    line ??= Number(at[1]);
    path = path.slice(0, at.index);
  }
  return path ? { kind: "file", path, line } : refused;
}

function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
