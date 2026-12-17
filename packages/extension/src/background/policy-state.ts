import {
  DEFAULT_POLICY,
  makeGrant,
  parsePolicy,
  type ApprovalGrant,
  type PolicyConfig,
  type RiskClass,
} from "@chaperone/shared";

const POLICY_KEY = "chaperone:policy";
const GRANTS_KEY = "chaperone:grants";
const TAINT_KEY = "chaperone:taint";
const EPOCH_KEY = "chaperone:epoch";

// Taint and grants are read-modify-write over session storage. Parallel
// actions (two snapshots completing at once, concurrent grant approvals)
// would otherwise read the same value and the last write would win, losing
// an origin or a grant. A promise chain serializes every mutation.
let stateWriteQueue: Promise<void> = Promise.resolve();

function serializeWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = stateWriteQueue.then(operation, operation);
  stateWriteQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

let cachedPolicy: PolicyConfig | undefined;

export async function loadPolicy(): Promise<PolicyConfig> {
  if (cachedPolicy) return cachedPolicy;
  const stored = await chrome.storage.local.get(POLICY_KEY);
  const raw = stored[POLICY_KEY] as unknown;
  if (raw === undefined) {
    cachedPolicy = DEFAULT_POLICY;
    return cachedPolicy;
  }
  const parsed = parsePolicy(raw);
  cachedPolicy = parsed;
  return parsed;
}

export async function savePolicy(policy: PolicyConfig): Promise<void> {
  cachedPolicy = policy;
  await chrome.storage.local.set({ [POLICY_KEY]: policy });
}

export function invalidatePolicyCache(): void {
  cachedPolicy = undefined;
}

export async function loadGrants(): Promise<ApprovalGrant[]> {
  const stored = await chrome.storage.session.get(GRANTS_KEY);
  const grants = (stored[GRANTS_KEY] as ApprovalGrant[] | undefined) ?? [];
  const now = Date.now();
  return grants.filter((grant) => grant.expiresAt > now);
}

export function addGrant(origin: string, risk: RiskClass, minutes: number): Promise<void> {
  // Commit actions always ask; a time-limited grant must never pre-approve
  // them, regardless of which caller asks.
  if (risk === "commit") return Promise.resolve();
  return serializeWrite(async () => {
    const grants = await loadGrants();
    grants.push(makeGrant(origin, risk, minutes));
    await chrome.storage.session.set({ [GRANTS_KEY]: grants });
  });
}

export function clearGrants(): Promise<void> {
  return serializeWrite(async () => {
    await chrome.storage.session.remove(GRANTS_KEY);
  });
}

export async function loadTaint(): Promise<string[]> {
  const stored = await chrome.storage.session.get(TAINT_KEY);
  return (stored[TAINT_KEY] as string[] | undefined) ?? [];
}

export function addTaint(origin: string): Promise<void> {
  return serializeWrite(async () => {
    const taint = await loadTaint();
    if (!taint.includes(origin)) {
      taint.push(origin);
      await chrome.storage.session.set({ [TAINT_KEY]: taint });
    }
  });
}

export function clearTaint(): Promise<void> {
  return serializeWrite(async () => {
    await chrome.storage.session.remove(TAINT_KEY);
  });
}

/**
 * Session storage survives service-worker restarts but not browser restarts.
 * Marking the epoch lets startup tell the two apart: a missing epoch after
 * attachments were restored means the browser restarted, so taint and grants
 * are gone and the caller must detach everything rather than continue with a
 * false sense of safety.
 */
export async function checkSessionEpoch(): Promise<"fresh" | "restarted"> {
  const stored = await chrome.storage.session.get(EPOCH_KEY);
  if (stored[EPOCH_KEY] === undefined) {
    await chrome.storage.session.set({ [EPOCH_KEY]: Date.now() });
    return "restarted";
  }
  return "fresh";
}
