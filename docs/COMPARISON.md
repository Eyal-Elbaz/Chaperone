# Chaperone vs other browser automation approaches

Chaperone is not a general browser automation framework. It is a safety layer
for letting an AI agent act inside the browser profile where you are already
logged in. That makes it good at some jobs and the wrong tool for others.

| | Chaperone | Playwright (e.g. Playwright MCP) | Built-in browser agent (e.g. Chrome's agent mode) |
| --- | --- | --- | --- |
| Browser/session | Your existing browser, your logged-in tabs | A browser the automation launches and controls | Your browser, vendor-managed |
| Scope of access | Only tabs you explicitly attach (per-origin permission) | Whatever the script navigates to | Usually the current tab/window, per vendor controls |
| Policy enforcement | In the extension, using the real DOM: per-origin mode, risk classes, taint, grants | None (the script is the policy) | Vendor-specific, mostly opaque |
| Approval UX | Extension side panel: origin, element, visible text, reasons, untrusted agent reason; allow once / deny / scoped grant / "treat as commit" | None | Vendor-specific |
| Credentials/cookies | Never read by the tool; redacted from snapshots; no `cookies` permission | Playwright has full profile access if you use a persistent context | Vendor-managed |
| Determinism | Accessibility snapshot + stable refs, re-verified at action time | Selectors/locators, full scripting API | Model-driven, less scriptable |
| Local-only | Yes: stdio MCP + 127.0.0.1 WebSocket, HMAC mutual auth, hash-chained audit | Yes, runs locally | Depends on vendor/cloud |
| Test automation / CI | Not a goal | Excellent | Poor |

## When to use which

- **Chaperone** - the task needs to happen in the user's *real, authenticated*
  session (their bank/portal/email/admin console), the user wants to see and
  approve risky steps, and you want a local audit trail. Also when you want
  policy to be visible and editable rather than implicit.
- **Playwright (script or MCP)** - you control the site or the test
  environment, you want repeatable scripted flows, parallel sessions, file
  uploads, network mocking, or CI runs. Do not point it at a live personal
  account unless you accept it has full access.
- **Built-in browser agent** - a quick conversational task where the vendor's
  integration and guardrails are enough, and you do not need Chaperone's
  explicit per-origin policy, approvals, or local audit log.

## Honest limits

- Chaperone does not automate page-level operations the content script cannot
  safely see: iframe interiors, closed shadow roots, native file dialogs.
  Snapshots now say so explicitly ("contents not visible to Chaperone").
- Chaperone dispatches synthetic `element.click()` (not trusted input events),
  so pages that require trusted events will not respond. See
  [CLICK_DISPATCH.md](./CLICK_DISPATCH.md).
- Chaperone's classifier is heuristic and pattern-based. Approvals show the
  reasons and users can teach missing commit labels from a denial, but it is
  not a proof of intent.
- It is not injection-proof; the point is to keep policy decisions outside the
  page and make the human the approver. See
  [THREAT_MODEL.md](./THREAT_MODEL.md).
