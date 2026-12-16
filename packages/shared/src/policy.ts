import type {
  ApprovalGrant,
  OriginPolicy,
  PolicyConfig,
  PolicyOutcome,
  RiskClass,
} from "./types";

export interface EvaluateInput {
  origin: string;
  risk: RiskClass;
  policy: PolicyConfig;
  grants?: ApprovalGrant[];
  now?: number;
  taint?: { sourceOrigins: string[] } | undefined;
  navigationTarget?: string;
}

export const TOOL_RISK: Record<string, RiskClass> = {
  list_attached_tabs: "read",
  snapshot: "read",
  click: "interact",
  type: "write",
  press_key: "write",
  scroll: "interact",
  navigate: "navigation",
  wait_for: "read",
  detach: "read",
};

export function originPolicyFor(policy: PolicyConfig, origin: string): OriginPolicy {
  return policy.origins[origin] ?? policy.defaultOrigin;
}

function activeGrant(grants: ApprovalGrant[] | undefined, origin: string, risk: RiskClass, now: number): ApprovalGrant | undefined {
  if (!grants || risk === "commit") return undefined;
  return grants.find((grant) => grant.origin === origin && grant.risk === risk && grant.expiresAt > now);
}

function commitAllowed(originPolicy: OriginPolicy, grants: ApprovalGrant[] | undefined, origin: string, now: number): boolean {
  if (originPolicy.allowCommit) return true;
  return activeGrant(grants, origin, "commit", now) !== undefined;
}

export function evaluatePolicy({
  origin,
  risk,
  policy,
  grants,
  now = Date.now(),
  taint,
  navigationTarget,
}: EvaluateInput): PolicyOutcome {
  const originPolicy = originPolicyFor(policy, origin);
  const base = { risk };

  if (originPolicy.mode === "block") {
    return {
      ...base,
      decision: "deny",
      code: "origin-blocked",
      explanation: `Origin ${origin} is blocked by policy.`,
    };
  }

  if (risk === "navigation" && navigationTarget) {
    const targetPolicy = originPolicyFor(policy, navigationTarget);
    if (targetPolicy.mode === "block") {
      return {
        ...base,
        decision: "deny",
        code: "origin-blocked",
        explanation: `Origin ${navigationTarget} is blocked by policy.`,
      };
    }
  }

  if (risk === "read") {
    return {
      ...base,
      decision: "allow",
      code: "read-allow",
      explanation: `Read-only actions are allowed on ${originPolicy.mode === "read-only" ? "read-only" : originPolicy.mode} origins.`,
    };
  }

  // Navigation is judged against where the agent is going, and taint is
  // compared against that destination: reading A then navigating to B needs
  // approval, while navigating to A again does not.
  const relevantOrigin = risk === "navigation" && navigationTarget ? navigationTarget : origin;
  const tainted = taint !== undefined && taint.sourceOrigins.some((source) => source !== relevantOrigin);
  const taintedSources = taint?.sourceOrigins.filter((source) => source !== relevantOrigin) ?? [];
  const taintSuffix = tainted
    ? ` Content from ${taintedSources.join(", ")} was read in this session, so this action is treated as higher risk.`
    : "";

  if (risk === "navigation") {
    if (tainted) {
      return {
        ...base,
        decision: "ask",
        code: "taint-approval",
        explanation: `Cross-origin taint: approval required before navigating to ${relevantOrigin}.${taintSuffix}`,
      };
    }
    if (originPolicy.mode === "allow" || originPolicy.mode === "read-only") {
      return {
        ...base,
        decision: "allow",
        code: "navigation-allow",
        explanation: `Navigation to ${origin} is permitted (mode: ${originPolicy.mode}).`,
      };
    }
    return {
      ...base,
      decision: "ask",
      code: "navigation-approval",
      explanation: `Navigation needs approval on ${origin} (mode: ${originPolicy.mode}).`,
    };
  }

  if (tainted) {
    return {
      ...base,
      decision: "ask",
      code: "taint-approval",
      explanation: `Cross-origin taint: approval required before acting on ${origin}.${taintSuffix}`,
    };
  }

  if (originPolicy.mode === "read-only") {
    return {
      ...base,
      decision: "deny",
      code: "read-only",
      explanation: `Origin ${origin} is read-only by policy.`,
    };
  }

  if (risk === "commit") {
    const granted = commitAllowed(originPolicy, grants, origin, now);
    if (originPolicy.mode === "allow" && granted) {
      return {
        ...base,
        decision: "allow",
        code: "commit-allow",
        explanation: `Commit actions are explicitly allowed on ${origin}.`,
      };
    }
    return {
      ...base,
      decision: "ask",
      code: originPolicy.mode === "allow" ? "commit-allow-requires-commit-permission" : "commit-approval",
      explanation: `Commit actions always require approval unless the origin is explicitly set to allow commits.`,
    };
  }

  const granted = activeGrant(grants, origin, risk, now) !== undefined;
  if (originPolicy.mode === "allow" || granted || originPolicy.mode === "ask") {
    if (originPolicy.mode === "ask" && !granted) {
      return {
        ...base,
        decision: "ask",
        code: "origin-ask",
        explanation: `Origin ${origin} is set to ask for ${risk} actions.`,
      };
    }
    return {
      ...base,
      decision: "allow",
      code: granted ? "grant-allow" : "origin-allow",
      explanation: granted
        ? `A time-limited approval covers ${risk} actions on ${origin}.`
        : `Origin ${origin} is fully allowed.`,
    };
  }

  return {
    ...base,
    decision: "ask",
    code: "default-ask",
    explanation: `Approval required for ${risk} action on ${origin}.`,
  };
}

export function makeGrant(origin: string, risk: RiskClass, minutes: number, now = Date.now()): ApprovalGrant {
  return { origin, risk, expiresAt: now + minutes * 60_000 };
}
