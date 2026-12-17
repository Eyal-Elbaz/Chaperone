# Threat model

Chaperone sits between an AI agent and the user's real, logged-in browser. That position is powerful, so this document is explicit about what is defended and what is not.

## Assets

1. The user's authenticated sessions (cookies, tokens) - Chaperone must never expose them.
2. The user's intent - the agent must not perform destructive or committing actions the user did not approve.
3. The integrity of the policy and approval decisions.

## Trust boundaries

| Component | Trusted? | Notes |
| --- | --- | --- |
| Page DOM / page content | **No** | Fully attacker-controlled. Snapshots, labels and findings all derive from it. |
| Agent (MCP client) | **No** | Treated as potentially manipulated by page content. Every call is policy-checked. |
| MCP server process | Partly | Runs as the user; holds the token; can send tool calls but cannot approve them. |
| Extension background worker | Yes | Enforces policy, owns approvals, sees the real DOM through the content script. |
| User | Yes | The only party who can attach tabs or approve actions. |

## Defended against

- **Origin confusion.** Policy is evaluated per origin in the extension, which knows the tab's real URL. The server's check is only a first pass.
- **Page-spoofed approvals.** Approval UI lives in the extension side panel, never in the page DOM. A page cannot draw or click it.
- **Silent commits.** Commit-class actions (submit, pay, delete, send, ...) are held unless the origin explicitly allows commits. Classification combines role, accessible name, form context, input type and multilingual pattern lists.
- **Cross-origin laundering.** Taint tracking forces approval before acting on a different origin after reading content from another one.
- **Credential leakage in snapshots.** Password fields, `cc-*` autocomplete fields and secret-looking strings (JWTs, API keys, bearer tokens, private keys) are masked before text leaves the content script.
- **Local network attackers.** The WebSocket binds to 127.0.0.1, the token is never transmitted, and connections from non-extension origins are rejected. A local process that can read the token file (same user account) can impersonate the extension - see below.
- **Tampering with history.** The audit log is hash-chained; edits or reordering are detectable (deletion of a suffix is not, see below).

## Explicitly NOT defended against

- **Prompt injection that you approve.** A page can still convince the agent to *request* a bad action. The defense is that you see it as an approval request with origin, target and reason. If you approve, it happens. Chaperone flags common injection patterns as a heuristic only - it is not injection-proof.
- **A compromised or malicious agent.** The agent runs with your privileges on your machine. Policy limits what it can do through Chaperone, not what it can do directly.
- **Malicious code on your machine.** Anything running as your user can read the token file, the extension storage, or attach to the browser. The token file is `0600`, but same-user processes are not isolated.
- **Suffix truncation of the audit log.** Deleting the newest lines leaves a valid prefix. Keep the log backed up or copy it elsewhere if you need full history.
- **Browser or extension compromise.** If Chrome or the extension itself is compromised, nothing here helps.
- **Sites without granted host permissions.** The extension cannot act there at all (that is the least-privilege design), so the agent receives an error rather than silent access.
- **File uploads via `type` on file inputs.** File inputs are classified as `write` and masked, but choosing a file through a click could open a native dialog the agent should not drive. Treat `file` inputs as out of scope for the MVP.
- **Closed shadow roots and child frames.** The snapshot walks the light DOM and open shadow roots; content in closed shadow roots or iframes is invisible to it (and therefore also cannot be operated on).

## Residual risks

1. **Approval fatigue.** A user who approves everything quickly is the weakest link. Commit actions are deliberately never auto-approved by grants.
2. **Classifier false negatives.** A commit control with an unusual label (or a language not in the pattern lists) may classify as `interact`. Form-context and sensitive-input heuristics reduce but do not eliminate this. Misclassifications only lower oversight when the origin is `allow` with `allowCommit`.
3. **Snapshot leakage of non-pattern secrets.** The redactor catches known formats. An arbitrary high-entropy string that is not a known secret format can still appear (the user can enable email/phone masking).
4. **Service worker lifetime.** Chrome may suspend the MV3 worker; in-memory approval state is lost and pending approvals resolve as denied.
5. **Race windows.** A ref resolved from an old snapshot may point at a different element after the page changes; actions re-verify the element fingerprint in the same content-script call, but a page can still change state between that check and the click's event dispatch.
6. **Iframes are a blind spot.** The content script runs only in the top frame. Content inside iframes is neither shown in snapshots nor operable through refs, so it cannot be *acted* on - but injection text hidden in an iframe is also not flagged in findings. A user could still be socially engineered by reading the frame themselves.
7. **Browser restart resets taint and grants.** Both live in `chrome.storage.session`, which Chrome clears on restart. Grants resetting is fail-closed; taint resetting is fail-open for the taint rule until content is read again.
8. **Local same-user attackers.** Any process running as the user can read the token file and the extension's storage. The Origin check and HMAC stop *other* origins, not same-user code with filesystem access.
9. **Cross-extension impersonation on the origin check.** By default the bridge accepts any `chrome-extension://` Origin as a first pass; the HMAC is the real gate. Pin `CHAPERONE_EXTENSION_ORIGIN` to your extension's id to tighten it.
10. **Audit log suffix truncation.** Deleting the newest lines leaves a valid prefix. Copy the log elsewhere if you need a complete history.
11. **Closed shadow roots and cross-origin iframes** are still invisible to the snapshot even after the open-shadow-root fix. Snapshots now name each iframe and state that its contents are not visible.
12. **Learned commit patterns are global and user-driven.** "Deny & treat as commit" appends the target label to the policy's commit pattern list, which applies on all origins. A label taught on one site can cause `commit` approvals for the same wording elsewhere; the user can edit the pattern list in the policy editor.
13. **Classification reasons are heuristic.** Approvals show the signals that fired (and a name/text mismatch warning), which helps users judge a request, but the classifier is pattern-based and can still be wrong in both directions.
14. **Optional local LLM fallback is heuristic.** When enabled (`CHAPERONE_LLM_URL`), page-derived target fields are sent to a loopback OpenAI-compatible endpoint (remote URLs are refused). The model could be prompt-injected by page text or return false positives; because suggestions can only escalate risk and add a labeled reason (never lower risk or auto-approve), the worst case is an extra approval prompt. Errors and timeouts fall back to the deterministic classifier.
