# fake-hc

Stands in for `hc`, which the host calls for two things (it runs `$HERDR_CHAT_HC`, default `hc`).

- The hand-off watch polls `hc get <terminal> --json`.
  A terminal is `$FAKE_HC_DIR/<address>.json`, holding what `hc get` would print, such as `{"state":"live"}` or `{"state":"finished"}`.
  Without that file it prints hc's `not_found` error and exits 3, like a terminal that was killed and cleaned up.
- The pane watch runs `hc connect`, herdr-core's JSON-RPC.
  The Herdr app's layout document is `$FAKE_HC_DIR/doc.json`.
  When that file changes, a subscriber gets an event, as from the real `hc`.
