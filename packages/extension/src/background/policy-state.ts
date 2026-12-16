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

export async function addGrant(origin: string, risk: RiskClass, minutes: number): Promise<void> {
  const grants = await loadGrants();
  grants.push(makeGrant(origin, risk, minutes));
  await chrome.storage.session.set({ [GRANTS_KEY]: grants });
}

export async function clearGrants(): Promise<void> {
  await chrome.storage.session.remove(GRANTS_KEY);
}

export async function loadTaint(): Promise<string[]> {
  const stored = await chrome.storage.session.get(TAINT_KEY);
  return (stored[TAINT_KEY] as string[] | undefined) ?? [];
}

export async function addTaint(origin: string): Promise<void> {
  const taint = await loadTaint();
  if (!taint.includes(origin)) {
    taint.push(origin);
    await chrome.storage.session.set({ [TAINT_KEY]: taint });
  }
}

export async function clearTaint(): Promise<void> {
  await chrome.storage.session.remove(TAINT_KEY);
}
