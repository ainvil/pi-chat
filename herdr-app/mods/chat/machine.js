// The machine that a chat runs on: null for this computer, else a server's name in Herdr (`hc machine ls`).
//
// On this computer, the server's terminal `t7` is called `box/t7`, and the ids of the server's spaces, tabs and
// panes have the same prefix. The server's own layout document, its labels and its hosts leave the prefix out.
// Inside the mod, every address and id has the prefix: `qualify()` adds it to what the server says, and `bare()`
// takes it off again for what the mod writes there.

/** The machine of an address or id ("box" for "box/t7"), or null for one of this computer's. */
export function machineOf(id) {
  const s = String(id ?? ""), at = s.indexOf("/");
  return at > 0 ? s.slice(0, at) : null;
}

/** An address or id as this computer names it: "box/t7" for the server box's "t7". */
export function qualify(machine, id) {
  if (id == null || id === "" || !machine) return id;
  return machineOf(id) ? id : `${machine}/${id}`;
}

/** An address or id as its own machine names it: "t7" for "box/t7". */
export function bare(id) {
  const s = String(id ?? ""), at = s.indexOf("/");
  return at > 0 ? s.slice(at + 1) : id;
}
