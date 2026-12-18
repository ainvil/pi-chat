// The error that a failed hc command reports. It imports nothing, so code that
// runs without the app (forward.js in its tests) can use it.

/** The error that a failed hc command `what` reports in its result `r`: its message with its hint, and its `kind`. If hc printed no error record, the message is what it printed. */
export function hcError(r, what) {
  const text = (r.stderr || r.stdout).trim();
  let error = null;
  try {
    error = JSON.parse(text).error;
  } catch {}
  const said = error ? `${error.message}${error.hint ? ` (${error.hint})` : ""}` : text || `${what}: exit ${r.code}`;
  return Object.assign(new Error(said), { kind: error?.kind });
}
