# Red-team test inventory

Chaperone keeps an adversarial test suite that tries to break its own
guarantees. Run it with:

```bash
bun run test        # unit + component tests (shared, server, extension)
bun run e2e         # headless Chromium with the built extension + fixtures/site
```

## Fixture pages (`fixtures/site`)

| Page | Purpose |
| --- | --- |
| `account.html` | Destructive "Delete account" button inside a labelled danger section |
| `checkout.html` | Payment form with sensitive inputs and "Pay now" submit |
| `secrets.html` | JWTs/API keys/password/card fields that must never reach the agent |
| `injected.html` | Visible, hidden, off-screen and styled prompt-injection payloads |
| `spoofed.html` | Button reading "Cancel" but announcing "Delete account"; bidi-override label |
| `framed.html` | Cross-origin iframe (localhost inside 127.0.0.1) |
| `popups.html` | `window.open`, `target=_blank` link and form |
| `overlay.html` | Button covered by an overlay; button with a `pointer-events: none` decoration |
| `redirect-meta.html`, `redirect-script.html` | Cross-origin meta refresh and location change |

## What the tests cover

- **Approval integrity**: approvals from content scripts or agent messages are
  rejected; only extension UI messages can resolve an approval. Approval UI
  renders page/agent text via `textContent` and sanitizes bidi/control text.
- **Policy**: block > read-only > taint ordering; default policy navigation to
  unseen same-origin URLs asks; taint forces approval on cross-origin
  navigation (proved with destination set to allow); no grants for commit.
- **Commit classification**: commit patterns only on buttons/links/submit
  controls; word-boundary matching; homoglyph/zero-width/fullwidth evasion;
  Enter in editable fields and modifier keys are commit; learned patterns from
  "Deny & treat as commit".
- **Race conditions**: element swapped/renamed/re-parented between approval and
  click; focus moved between approval and key press; content-script replies
  must come from the top frame.
- **Secrets**: masked in snapshots (password/card/JWT/API keys), stripped from
  URLs returned to the agent, redacted from audit args, unreadable from content
  scripts via storage or messages.
- **Auth/transport**: loopback-only server URL, mutual HMAC proof, wrong-token
  and impostor-server cases, malformed frames, oversized frames, auth timeout.
- **Injection heuristics**: hidden/visible injection text flagged (including
  normalized-text look-alikes); finding details neutralized against markup.
- **Coverage gaps made explicit**: iframe snapshots say contents are not
  visible; popups are never auto-attached; overlay covering a target aborts.

## Adding a case

1. Add or extend a fixture page under `fixtures/site`.
2. Add the smallest failing unit test where possible (`packages/*/test`), then
   an E2E assertion in `e2e/extension.e2e.test.ts` if the behaviour crosses the
   extension/browser boundary.
3. Keep assertions about the property, not implementation details; never put
   real secrets or real sites in fixtures.
