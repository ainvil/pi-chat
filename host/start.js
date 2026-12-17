// Loads the host (main.ts). This file is plain JavaScript, so it also runs if Node can't load the host: an old Node
// that doesn't run TypeScript, or a missing package. It then prints the reason last, as main.ts does for its own errors.
import("./main.ts").catch((e) => {
  console.error(e);
  console.error(`herdr-chat-host: ${e.message} (Node ${process.version})`);
  process.exit(1);
});
