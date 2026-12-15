// An ACP agent's child (`<agent> acp`): the shared JSON-RPC stdio process (../jsonrpc.ts), JSON-RPC 2.0 as ACP wants it.
import { JsonRpcProcess, RpcError } from "../jsonrpc.ts";

export { RpcError as AcpRpcError };
export type { ExitInfo, RequestId } from "../jsonrpc.ts";

export class AcpProcess extends JsonRpcProcess {
  /** `label`: the agent's name in errors ("Antigravity exited"). */
  constructor(opts: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; label: string }) {
    super({ ...opts, jsonrpc: true });
  }
}
