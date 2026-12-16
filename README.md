# Chaperone

An open-source (MIT) Chrome MV3 extension plus a local MCP server that lets an AI agent operate tabs in **your own logged-in browser**, under a browser-aware safety policy.

Generic browser proxies only see `click(ref=12)`. Chaperone knows *which site*, *which element*, and *what that element does* - a "Delete account" button is not the same as "Show details" - and holds risky actions for your approval.

- **Local only.** No cloud, no telemetry. The MCP server speaks stdio to your agent and a loopback WebSocket to the extension.
- **You attach tabs.** The agent can only touch tabs you explicitly attach, and least-privilege host permissions are requested per origin at runtime.
- **Approvals live in extension UI**, never in the page, so a page cannot spoof or click them.
- **Not injection-proof.** Page content is untrusted. Chaperone flags likely prompt injection as a heuristic and keeps policy decisions outside the page, but no browser agent can be made injection-proof. See [THREAT_MODEL.md](./THREAT_MODEL.md).

## Install

Requires [Bun](https://bun.sh) (or Node 20+ with npm) and Chrome/Chromium 116+.

```bash
git clone <repo> chaperone && cd chaperone
bun install
bun run build          # builds the extension into packages/extension/dist
```

Load the extension:

1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** -> select `packages/extension/dist`.
3. Open the side panel (toolbar icon) and paste the token from `~/.local/share/chaperone/token` in **Settings** (the server prints nothing sensitive; the token file is created on first server run with `0600` permissions).

Register the MCP server with your agent client (any MCP client that supports stdio), for example:

```json
{
  "mcpServers": {
    "chaperone": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/chaperone/packages/server/src/index.ts"]
    }
  }
}
```

## 2-minute demo (fixture site, no real sites)

Run everything against the local fixture shop:

```bash
bun run fixture                       # serves http://127.0.0.1:4173
bun run --cwd packages/server start    # starts the MCP server + loopback bridge
```

Then, with the extension loaded and connected:

1. Open `http://127.0.0.1:4173/` in a tab, click the Chaperone icon, **Attach this tab** (Chrome asks to allow this origin - allow it).
2. In your agent, ask: *"Take a snapshot of the attached tab and open the checkout page."*
3. Go to `/checkout.html` and ask the agent to fill the card fields and click **Pay now**. The action is classified as `commit` and the side panel shows an approval card with the origin, the element label, and the agent's reason. Approve once, deny, or allow commits on this site for N minutes.
4. Visit `/injected.html` and ask for a snapshot. The hidden injection payload appears inside a delimited `untrusted_data` block with `findings` - and the policy panel still shows the origin as `ask`: page text cannot change policy.
5. Click **Detach all** (kill switch): every attached tab is released immediately.

Run the automated suite instead: `bun test` for unit tests, `bun run e2e` for the Chromium E2E (needs a Playwright Chromium in `~/.cache/ms-playwright`).

## Architecture

```
agent  --stdio(MCP)-->  packages/server  --ws://127.0.0.1-->  packages/extension
                          (first-pass)                        (enforces policy, sees the DOM)
```

- `packages/shared` - types, zod policy schema, risk classifier, redactor, HMAC auth, wire protocol. Both sides use identical logic.
- `packages/server` - MCP stdio server, loopback bridge with origin allow-listing and HMAC challenge-response, hash-chained audit log.
- `packages/extension` - content script (snapshot/refs/actions), background worker (policy enforcement, approvals, taint, grants, rate limits, idle detach), popup and side panel.
- `fixtures/site` - the local demo/test site.

Additional design notes: [click dispatch](./docs/CLICK_DISPATCH.md), [threat model](./docs/THREAT_MODEL.md).

Policy enforcement lives in the extension because it sees the real DOM; the server only does a cheap first-pass check.

## Policy

JSON validated by schema (default shown):

```json
{
  "version": 1,
  "defaultOrigin": { "mode": "read-only", "allowCommit": false },
  "origins": {
    "http://127.0.0.1:4173": { "mode": "ask", "allowCommit": true }
  },
  "idleTimeoutMs": 900000,
  "approvalTimeoutMs": 60000,
  "rateLimits": { "default": { "max": 120, "windowMs": 60000 }, "perTool": {} },
  "masking": { "maskEmail": false, "maskPhone": false }
}
```

- Per-origin `mode`: `block` | `read-only` | `ask` | `allow`. Unknown origins use `read-only`.
- Risk classes: `read`, `interact`, `write`, `commit`, `navigation`.
- Commit actions always ask unless the origin explicitly sets `allowCommit` (or you granted commits for N minutes).
- Taint: once the agent reads content from origin A, acting or navigating elsewhere needs approval.
- Edit the full policy from the side panel (Policy tab) or with `CHAPERONE_POLICY=/path/to/policy.json`.

## Security model in one paragraph

The extension and server share a 256-bit token generated on first run and stored user-only; they prove knowledge of it with HMAC challenge-response, so it never crosses the wire. The WebSocket binds to 127.0.0.1 and rejects connections whose Origin is not an extension origin. Snapshots mask password fields, card fields, and secret-looking strings. Every tool call is written to an append-only, SHA-256 hash-chained audit log with redacted arguments. See [SECURITY.md](./SECURITY.md) and [THREAT_MODEL.md](./THREAT_MODEL.md).

## License

MIT
