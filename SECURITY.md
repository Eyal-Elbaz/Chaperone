# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately to the maintainers (open a private security advisory on the repository, or email the maintainers listed there). Do not open a public issue for anything that could leak user data or bypass policy. We aim to acknowledge reports quickly and will credit reporters who want it.

Please include: affected version/commit, steps to reproduce, impact, and whether any cookie, token or storage value could be exposed.

## In scope

- Policy bypasses (an action executed without the required approval).
- Token or cookie leakage (anything that returns cookies, storage values or auth headers).
- Authentication flaws in the extension/server handshake.
- Origin checks that can be confused.
- Approval UI that a page could influence.

## Out of scope

- Prompt injection that the *user approves* - see `docs/THREAT_MODEL.md`; Chaperone is explicitly not injection-proof.
- Attacks that require code execution as the user on the same machine.
- Social engineering the user into approving an action.

## Design commitments

- No `cookies` permission is requested, and cookie/storage/auth-header values are never read or returned.
- No stealth, anti-bot evasion, captcha or paywall bypassing.
- Local only: no cloud, no telemetry, no remote access.
- Least privilege: host permissions are optional and granted per origin at runtime.

## Audit log

Every tool call is appended to `~/.local/share/chaperone/audit.jsonl` as a hash-chained record (time, tool, origin, risk class, decision, approver, redacted arguments). Verify integrity with the `AuditLog.verify()` helper in `packages/server`.
