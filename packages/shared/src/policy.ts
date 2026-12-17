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
  const targetPolicy = risk === "navigation" && navigationTarget ? originPolicyFor(policy, navigationTarget) : undefined;
  const base = { risk };

  // 1. Block wins over everything, including taint.
  if (originPolicy.mode === "block") {
    return {
      ...base,
      decision: "deny",
      code: "origin-blocked",
      explanation: `Origin ${origin} is blocked by policy.`,
    };
  }
  if (targetPolicy?.mode === "block") {
    return {
      ...base,
      decision: "deny",
      code: "origin-blocked",
      explanation: `Origin ${navigationTarget} is blocked by policy.`,
    };
  }

  if (risk === "read") {
    return {
      ...base,
      decision: "allow",
      code: "read-allow",
      explanation: `Read-only actions are allowed on ${originPolicy.mode === "read-only" ? "read-only" : originPolicy.mode} origins.`,
    };
  }

  // 2. A read-only origin denies actions before taint can turn them into an
  //    approval request. Navigation is handled separately: it is not an
  //    action performed on this origin.
  if (originPolicy.mode === "read-only" && risk !== "navigation") {
    return {
      ...base,
      decision: "deny",
      code: "read-only",
      explanation: `Origin ${origin} is read-only by policy.`,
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

  // 3. Taint.
  if (tainted) {
    return {
      ...base,
      decision: "ask",
      code: "taint-approval",
      explanation: `Cross-origin taint: approval required before acting on ${origin}.${taintSuffix}`,
    };
  }

  if (risk === "navigation") {
    if (targetPolicy) {
      // Cross-origin navigation: the destination's policy governs.
      if (targetPolicy.mode === "allow" || targetPolicy.mode === "read-only") {
        return {
          ...base,
          decision: "allow",
          code: "navigation-allow",
          explanation: `Navigation to ${relevantOrigin} is permitted (mode: ${targetPolicy.mode}).`,
        };
      }
      return {
        ...base,
        decision: "ask",
        code: "navigation-approval",
        explanation: `Navigation to ${relevantOrigin} needs approval (mode: ${targetPolicy.mode}).`,
      };
    }
    // Same-origin navigation is an agent-typed URL, not a link the agent saw:
    // in read-only or ask mode it needs approval rather than being allowed.
    if (originPolicy.mode === "allow") {
      return {
        ...base,
        decision: "allow",
        code: "navigation-allow",
        explanation: `Navigation to ${origin} is permitted (mode: allow).`,
      };
    }
    return {
      ...base,
      decision: "ask",
      code: "navigation-approval",
      explanation: `Same-origin navigation to ${origin} needs approval (mode: ${originPolicy.mode}).`,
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
