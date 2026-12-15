// Starts the real host on the devin provider with fake-devin. Its HOME is the test's temp dir, so the chat's locks
// (beside Devin's data dir) stay inside it.
import { join } from "node:path";
import { readFileSync, existsSync } from "node:fs";
import { Host, ROOT } from "../host/harness.ts";

export const FAKE_DEVIN = join(ROOT, "tests", "fake-devin", "fake-devin.mjs");

export class DevinHost extends Host {
  get home(): string {
    return join(this.dir, "home");
  }
  get devinLog(): string {
    return join(this.dir, "devin-rpc.jsonl");
  }
  get devinPidFile(): string {
    return join(this.dir, "devin.pid");
  }
  /** What the host sent to fake-devin: requests, notifications and answers. */
  devinMessages(): any[] {
    if (!existsSync(this.devinLog)) return [];
    return readFileSync(this.devinLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }
  requests(method?: string): any[] {
    return this.devinMessages().filter((m) => m.method && (!method || m.method === method));
  }
}

export async function devinHost(o: { name: string; session?: string; ignoreEof?: boolean; seed?: string; noConfigOption?: boolean }): Promise<DevinHost> {
  const h = new DevinHost({ name: o.name, provider: "devin", agent: FAKE_DEVIN, ...(o.session ? { session: o.session } : {}) });
  h.opts.env = {
    HOME: h.home, XDG_DATA_HOME: "", APPDATA: "",
    FAKE_DEVIN_LOG: h.devinLog, FAKE_DEVIN_PID_FILE: h.devinPidFile,
    ...(o.ignoreEof ? { FAKE_DEVIN_IGNORE_EOF: "1" } : {}),
    ...(o.seed ? { FAKE_DEVIN_SEED: o.seed } : {}),
    ...(o.noConfigOption ? { FAKE_DEVIN_NO_CONFIG_OPTION: "1" } : {}),
  };
  await h.start();
  return h;
}
