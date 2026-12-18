// The app's "fs/promises", on the same files as herdr's readTextFile.
import { app } from "./app.ts";

export async function writeFile(path: string, text: string): Promise<void> {
  app.files.set(path, text);
}

export async function mkdir(_path: string, _options?: { recursive?: boolean }): Promise<void> {}
