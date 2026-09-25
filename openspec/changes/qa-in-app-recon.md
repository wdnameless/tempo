# Recon — QA in the app, on a free port (tooling)

Tier T1. User directive: «В брузере ничего не тестируй, тестируй в приложении и на свободных портах».

## Why this is not just a preference
The browser preview is not the application. Two defects from this session prove it:
- The AI intake's Apply looked fine in the browser while the rows it created were being soft-deleted by the mirror-persist — the browser has no Tauri IPC, so persistence silently no-ops there.
- The legacy-import fix passed its unit tests and looked correct, yet failed in the real app until the cache-ordering defect was found by driving the actual window.

So verification must run against the shipped window, and the debug port must be allocated, not assumed — an earlier session hardcoded 9333 and collided with a sibling run.

## What was added
`scripts/app-qa.mjs` — launches Tempo, asks the OS for a free port (`listen(0)`), passes it as `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<n>`, waits for the window to expose a page target, and prints `DEBUG_PORT=<n>` + `READY <url>`. `--port N` pins a port when a caller needs to; `--no-launch` just allocates.
`scripts/cdp.mjs` — one-shot CDP client for that window: `--eval <expr>` returns JSON, `--screenshot <path>` captures. Pair it with the allocated port.
`package.json` — `qa:app`, `qa:cdp`.

## Acceptance check (executed)
```
$ node scripts/app-qa.mjs
DEBUG_PORT=49432
READY http://tauri.localhost/
$ node scripts/cdp.mjs --port 49432 --eval "{title, version, accent}"
{ "title": "Tempo", "version": "v0.23.12", "accent": "#E6E6EA" }
$ node scripts/cdp.mjs --port 49432 --screenshot .tmp/qa-helper-proof.png
screenshot -> .tmp/qa-helper-proof.png
```
The window was real (it shows the shipped v0.23.12 with the user's data), the port was OS-allocated and released when the app closed, and the screenshot came from the app, not a browser.

## Standing rule for this repo
- UI/behaviour verification runs in the application via `scripts/app-qa.mjs` + `scripts/cdp.mjs`.
- Never assume a port: allocate it, print it, pass it. (`rule://enterprise-directives` §3.)
- `vite` may still serve the frontend for the app itself (`tauri dev` uses it); what is forbidden is treating a browser page as the thing under test.
