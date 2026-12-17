# Example policy and audit records

## Policy file

Save as `~/.local/share/chaperone/policy.json` or set `CHAPERONE_POLICY`. It is
validated by `policyConfigSchema` (zod); invalid files are rejected.

```json
{
  "version": 1,
  "idleTimeoutMs": 900000,
  "approvalTimeoutMs": 60000,
  "approvalGrantMinutes": 10,
  "defaultOrigin": { "mode": "read-only", "allowCommit": false },
  "origins": {
    "http://127.0.0.1:4173": { "mode": "ask", "allowCommit": true },
    "https://bank.example": { "mode": "ask", "allowCommit": false }
  },
  "rateLimits": {
    "default": { "max": 120, "windowMs": 60000 },
    "perTool": { "click": { "max": 30, "windowMs": 60000 } }
  },
  "masking": { "maskEmail": true, "maskPhone": true },
  "patterns": {
    "commit": ["delete", "pay", "send", "transfer", "מחק", "שלם", "שלח"],
    "write": ["edit", "search"],
    "interact": ["expand", "next"],
    "injection": ["ignore previous instructions"]
  },
  "snapshotMaxChars": 30000
}
```

Modes: `block` (deny all), `read-only` (reads allowed, actions denied,
navigation to unseen URLs asks), `ask` (actions need approval), `allow` (actions
permitted; commits still need `allowCommit: true`). Unknown origins use
`defaultOrigin`.

## Audit log

Append-only, SHA-256 hash-chained JSONL at `~/.local/share/chaperone/audit.jsonl`.
Every tool call writes an `intent` entry before contacting the bridge, then an
`outcome` entry. Failures are recorded as `deny` (policy/user), `timeout`,
`aborted` (target/focus changed) or `error`. Arguments are redacted.

```jsonl
{"args":{"reason":"click the delete button","ref":"e4","tab":12},"approver":"none","decision":"intent","origin":null,"phase":"intent","risk":"interact","seq":1,"time":"2026-01-01T10:00:00.000Z","tool":"click","prev":"0000000000000000000000000000000000000000000000000000000000000000","hash":"…"}
{"args":{"reason":"click the delete button","ref":"e4","tab":12},"approver":"user","decision":"deny","code":"approval-denied","origin":null,"phase":"outcome","risk":"interact","seq":2,"time":"2026-01-01T10:00:05.000Z","tool":"click","prev":"…","hash":"…"}
{"args":{"reason":"fill the form","ref":"e2","tab":12,"text":"[redacted:jwt]"},"approver":"policy","decision":"intent","origin":null,"phase":"intent","risk":"write","seq":3,"time":"2026-01-01T10:00:06.000Z","tool":"type","prev":"…","hash":"…"}
{"args":{"reason":"fill the form","ref":"e2","tab":12,"text":"[redacted:jwt]"},"approver":"user","decision":"ask","origin":"https://shop.example","phase":"outcome","risk":"write","seq":4,"time":"2026-01-01T10:00:09.000Z","tool":"type","prev":"…","hash":"…"}
```

Verify a log with `AuditLog.verify()` from `packages/server/src/audit.ts`.
Note the limitation in `THREAT_MODEL.md`: deleting the newest lines leaves a
valid prefix, so copy the log elsewhere if you need full history.
