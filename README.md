<div align="center">
  <img src="./docs/media/hero-banner.png" alt="Chaperone — Browser-aware safety layer for AI agents" width="100%" />

  <br /><br />

  <p>
    <img src="https://img.shields.io/badge/License-MIT-4cc2ff?style=for-the-badge" alt="License: MIT" />
    <img src="https://img.shields.io/badge/Chrome-MV3%20116%2B-4ade80?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Chrome MV3" />
    <img src="https://img.shields.io/badge/Protocol-MCP%20stdio-ffc857?style=for-the-badge" alt="MCP stdio" />
    <img src="https://img.shields.io/badge/Runtime-Bun%20%7C%20Node%2020%2B-f472b6?style=for-the-badge" alt="Bun or Node 20+" />
    <img src="https://img.shields.io/badge/Telemetry-None%20(Local--only)-8598ad?style=for-the-badge" alt="Local-only" />
  </p>

  <p>
    <strong>An open-source Chrome MV3 extension + local MCP server that lets AI agents operate tabs in <em>your own logged-in browser</em> under a browser-aware safety policy.</strong>
  </p>

  <p>
    <a href="#live-demo">Live Demo</a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="#install">Install</a> ·
    <a href="#2-minute-demo-fixture-site-no-real-sites">2-Min Demo</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#policy">Policy</a> ·
    <a href="#security-model">Security</a>
  </p>
</div>

---

Generic browser proxies only see `click(ref=12)`. **Chaperone** knows *which site*, *which element*, and *what that element does* — a **"Delete account"** or **"Pay now"** button is never treated the same as **"Show details"** — and holds risky actions for your explicit approval.

- **Local-only.** No cloud, no telemetry. The MCP server speaks `stdio` to your agent and a loopback WebSocket (`127.0.0.1`) to the extension.
- **Explicit tab attachment.** The agent can only touch tabs you attach, with least-privilege host permissions requested per origin at runtime.
- **Extension-isolated approvals.** Approval cards live in Chrome's extension side panel — never injected into the page — so untrusted page scripts cannot spoof or click them.
- **Defense in depth, not magic.** Page content is untrusted. Chaperone flags likely prompt injection heuristically and keeps policy decisions outside the page, though no browser agent can be made injection-proof. See [THREAT_MODEL.md](./docs/THREAT_MODEL.md).

---

## Live Demo

> Agent fills out the checkout form on the local Fixture Shop and attempts `click("Pay now")`. Chaperone classifies the action as `COMMIT`, pauses execution, and renders an approval card in the side panel until you click **Approve once**.

<div align="center">
  <img src="./docs/media/demo.gif" alt="Chaperone live demo: checkout approval flow" width="100%" />
  <br />
  <sub>Prefer video? <a href="./docs/media/demo.mp4">Watch <code>demo.mp4</code></a> (recorded directly from Chromium + Chaperone extension).</sub>
</div>

---

## Screenshots

<table>
  <tr>
    <td align="center" width="33%">
      <img src="./docs/media/screenshot-popup.png" alt="Chaperone Popup" width="100%" />
      <br />
      <strong>Tab Attachment & Kill Switch</strong>
      <br />
      <sub>Attach/detach individual tabs or release everything at once.</sub>
    </td>
    <td align="center" width="33%">
      <img src="./docs/media/screenshot-approvals.png" alt="Chaperone Approvals" width="100%" />
      <br />
      <strong>DOM-Verified Approval Card</strong>
      <br />
      <sub>Shows real origin, element role/name, form target, and untrusted agent reason.</sub>
    </td>
    <td align="center" width="33%">
      <img src="./docs/media/screenshot-policy.png" alt="Chaperone Policy" width="100%" />
      <br />
      <strong>Per-Origin Policy Editor</strong>
      <br />
      <sub>Configure <code>block</code>, <code>read-only</code>, <code>ask</code>, or <code>allow</code> per site.</sub>
    </td>
  </tr>
</table>

---

## Architecture

```mermaid
flowchart LR
    Agent["AI Agent / MCP Client"] -- "stdio (MCP)" --> Server["packages/server<br/>(First-pass check & audit log)"]
    Server -- "ws://127.0.0.1 (HMAC)" --> Bg["packages/extension<br/>Background Worker<br/>(Policy, Approvals, Taint, Grants)"]
    Bg -- "chrome.tabs / scripting" --> Content["Content Script<br/>(Snapshot, Refs, Click Dispatch)"]
    Bg <--> UI["Side Panel & Popup<br/>(Human Approval UI)"]
```

| Package | Responsibility |
| :--- | :--- |
| [`packages/shared`](./packages/shared) | Types, Zod policy schema, risk classifier, secret redactor, HMAC auth, wire protocol. Both sides share identical logic. |
| [`packages/server`](./packages/server) | MCP `stdio` server, loopback bridge with extension-origin allow-listing and HMAC challenge-response, hash-chained audit log. |
| [`packages/extension`](./packages/extension) | Content script (DOM snapshot/refs/actions), background worker (policy enforcement, approvals, taint, grants, rate limits, idle detach), popup & side panel. |
| [`fixtures/site`](./fixtures/site) | Local demo and E2E test site (checkout, destructive account actions, secret masking, prompt injection). |

Policy enforcement lives in the extension because it sees the real DOM; the server performs a cheap first-pass check.  
Additional design notes: [Click Dispatch](./docs/CLICK_DISPATCH.md) · [Comparison with Playwright MCP / built-in browser agents](./docs/COMPARISON.md) · [Red-team test inventory](./docs/REDTEAM.md) · [Example policy and audit records](./docs/EXAMPLES.md) · [Threat Model](./docs/THREAT_MODEL.md) · [Security](./SECURITY.md)

---

## Install

Requires [Bun](https://bun.sh) (or Node 20+ with npm) and Chrome/Chromium 116+.

```bash
git clone <repo> chaperone && cd chaperone
bun install
bun run build          # builds the extension into packages/extension/dist
```

### Load the extension

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `packages/extension/dist`.
3. Open the Chaperone side panel (toolbar icon) and paste the token from `~/.local/share/chaperone/token` in **Settings** (created on first server run with `0600` permissions; never printed to stdout).

### Register the MCP server

Add Chaperone to any MCP client that supports `stdio`:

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

---

## 2-Minute Demo (fixture site, no real sites)

Run everything against the local fixture shop:

```bash
bun run fixture                       # serves http://127.0.0.1:4173
bun run --cwd packages/server start    # starts the MCP server + loopback bridge
```

Then, with the extension loaded and connected:

1. Open `http://127.0.0.1:4173/` in a tab, click the Chaperone icon, and click **Attach this tab** (Chrome prompts to allow the origin — allow it).
2. In your agent, ask: *"Take a snapshot of the attached tab and open the checkout page."*
3. On `/checkout.html`, ask the agent to fill the card fields and click **Pay now**. The action is classified as `commit` and the side panel displays an approval card with the origin, element label, form target, and the agent's reason. Approve once, deny, or allow commits on this site for N minutes.
4. Visit `/injected.html` and ask for a snapshot. The hidden injection payload appears inside a delimited `untrusted_data` block with `findings`, while the policy panel still shows the origin as `ask` — page text cannot alter policy.
5. Click **Detach all** (kill switch): every attached tab is released immediately.

### Automated tests

```bash
bun test        # unit tests across packages
bun run e2e     # Chromium E2E suite (requires Playwright Chromium in ~/.cache/ms-playwright)
```

---

## Policy

JSON validated by Zod schema (default shown):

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

| Concept | Details |
| :--- | :--- |
| **Origin modes** | `block` \| `read-only` \| `ask` \| `allow` — unknown origins default to `read-only`. |
| **Risk classes** | `read`, `interact`, `write`, `commit`, `navigation`. |
| **Commit gate** | `commit` actions always ask unless the origin explicitly sets `allowCommit` or you grant commits for N minutes. |
| **Taint tracking** | Once the agent reads content from origin A, acting or navigating elsewhere requires approval. |
| **Editing** | Edit live in the side panel (**Policy** tab) or pass `CHAPERONE_POLICY=/path/to/policy.json`. |

---

## Optional: Local LLM-Assisted Classification

Chaperone's classifier is deterministic and pattern-based. You can optionally add a **local** LLM as an escalation-only fallback for `click` / `type` targets that rules classify as `interact` or `write`.

This is **off by default**. Enable it by pointing the server at a local OpenAI-compatible chat endpoint, for example Ollama (`http://127.0.0.1:11434/v1/chat/completions`) or a llama.cpp server:

```bash
ollama serve & ollama pull llama3.2

CHAPERONE_LLM_URL=http://127.0.0.1:11434/v1/chat/completions \
CHAPERONE_LLM_MODEL=llama3.2 \
bun run --cwd packages/server start
```

| Environment variable | Meaning |
| :--- | :--- |
| `CHAPERONE_LLM_URL` | Full OpenAI-compatible chat-completions URL. Must be a loopback `http(s)` address (`127.0.0.1`, `::1`, or `localhost`); anything else is ignored and logged. Unset = disabled. |
| `CHAPERONE_LLM_MODEL` | Model name sent in the request (default `llama3.2`). |
| `CHAPERONE_LLM_TIMEOUT_MS` | Server-side request timeout in milliseconds (default `3000`). |

Safety properties of the fallback:

- **Loopback only.** The endpoint URL is validated locally; remote/cloud URLs are refused, keeping this feature inside the local-only guarantee.
- **Escalation only.** The suggestion is combined with `maxRisk`: it can raise risk (for example `interact` → `commit`, which then requires approval), never lower it. Targets already classified `commit` skip the LLM call entirely.
- **Clearly labeled.** When the suggestion raises risk, the approval's **Why** row includes `LLM-suggested (local model): <reason>` alongside the deterministic rule reasons.
- **Never auto-approves.** LLM output only raises risk; the policy engine and approval flow still decide.
- **Best-effort.** HTTP errors, timeouts, malformed output, or an unreachable endpoint fall back silently to the deterministic classifier (the extension also times out its request after ~4s). Because it is a fallback, the action is never blocked by LLM unavailability.
- **Untrusted input.** Target fields (role, accessible name, visible text, section/fieldset label, form target, origin) are sent as clamped JSON data, and the system prompt instructs the model to ignore instructions inside page text. Treat the result as a heuristic, not proof.

The feature is also negotiated over the authenticated WebSocket: the server advertises `llm: true/false` in `auth-ok`, and the extension only sends classification requests when advertised.

---

## Security Model

The extension and server share a 256-bit token generated on first run and stored user-only (`0600`). They prove knowledge of it via HMAC challenge-response so the secret never crosses the wire. The WebSocket binds strictly to `127.0.0.1` and rejects connections whose `Origin` is not an extension origin. Snapshots mask password fields, card fields, and secret-looking strings, and every tool call is written to an append-only, SHA-256 hash-chained audit log with redacted arguments.

See [SECURITY.md](./SECURITY.md) and [docs/THREAT_MODEL.md](./docs/THREAT_MODEL.md).

---

## License

[MIT](./LICENSE)
