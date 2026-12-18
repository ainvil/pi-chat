import { Socket, app } from "./app.ts";

export const WebSocket = {
  async connect(url: string): Promise<Socket> {
    const server = app.servers.get(url);
    if (!server) throw new Error(`Connection refused: ${url}`);
    const socket = new Socket();
    server(socket);
    return socket;
  },
};
