import {
  parsePolicy,
  sanitizeUntrusted,
  type ApprovalRequest,
  type AttachedTabInfo,
  type PolicyConfig,
} from "@chaperone/shared";
import { agentBadgeLabel, approvalsTabLabel, tabsEmptyMessage } from "./status-labels";
import { groupApprovals, isBatchable } from "./approval-groups";

interface StateResponse {
  ok: boolean;
  state: {
    tabs: AttachedTabInfo[];
    status: "connected" | "disconnected" | "auth-failed";
    policy: PolicyConfig;
    taint: string[];
  };
}

async function send<T>(message: Record<string, unknown>): Promise<T> {
  return chrome.runtime.sendMessage(message) as Promise<T>;
}

function el<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing #${id}`);
  return element as T;
}

let approvals: ApprovalRequest[] = [];
const countdowns = new Map<string, ReturnType<typeof setInterval>>();

function renderApprovals(): void {
  const container = el("approvals");
  container.replaceChildren();
  el("approvals-empty").classList.toggle("hidden", approvals.length > 0);
  const approvalsTab = document.querySelector<HTMLButtonElement>('.nav[data-view="approvals"]');
  if (approvalsTab) approvalsTab.textContent = approvalsTabLabel(approvals.length);

  const resolveOne = (
    request: ApprovalRequest,
    approved: boolean,
    grantMinutes?: number,
    markAsCommit?: boolean,
  ): Promise<void> =>
    send({
      type: "chaperone:resolve-approval",
      response: { id: request.id, approved, grantMinutes, markAsCommit },
    }).then(() => {
      approvals = approvals.filter((entry) => entry.id !== request.id);
      renderApprovals();
    });

  const resolveGroup = (requests: ApprovalRequest[], approved: boolean): Promise<void> =>
    Promise.all(
      requests.map((request) =>
        send({
          type: "chaperone:resolve-approval",
          response: { id: request.id, approved },
        }),
      ),
    ).then(() => {
      const ids = new Set(requests.map((request) => request.id));
      approvals = approvals.filter((entry) => !ids.has(entry.id));
      renderApprovals();
    });

  for (const group of groupApprovals(approvals)) {
    if (group.requests.length > 1) {
      const header = document.createElement("div");
      header.className = "approval-group-header";
      const summary = document.createElement("span");
      summary.textContent = `${group.requests.length} × ${group.risk} on ${group.origin}`;
      const groupActions = document.createElement("div");
      groupActions.className = "actions";
      if (isBatchable(group)) {
        const approveAll = document.createElement("button");
        approveAll.className = "primary";
        approveAll.textContent = `Approve all ${group.requests.length}`;
        approveAll.addEventListener("click", () => void resolveGroup(group.requests, true));
        groupActions.append(approveAll);
      }
      const denyAll = document.createElement("button");
      denyAll.className = "secondary";
      denyAll.textContent = `Deny all ${group.requests.length}`;
      denyAll.addEventListener("click", () => void resolveGroup(group.requests, false));
      groupActions.append(denyAll);
      header.append(summary, groupActions);
      container.append(header);
    }

  for (const request of group.requests) {
      const card = document.createElement("div");
      card.className = "approval-card";
      const head = document.createElement("div");
      head.className = "head";
      const action = document.createElement("strong");
      action.textContent = sanitizeUntrusted(request.action);
      const risk = document.createElement("span");
      risk.className = `risk risk-${request.risk}`;
      risk.textContent = request.risk;
      head.append(action, risk);

      const dl = document.createElement("dl");
      const rows: Array<[string, string]> = [];
      if (request.context) {
        rows.push(["Origin", request.context.origin]);
        rows.push(["Role", request.context.role]);
        rows.push(["Name", request.context.name || "(none)"]);
        rows.push(["Visible text", request.context.visibleText || "(none)"]);
        if (request.context.formTarget) rows.push(["Form target", request.context.formTarget]);
        if (request.context.reasons && request.context.reasons.length > 0) {
          rows.push(["Why", request.context.reasons.join("; ")]);
        }
      } else {
        rows.push(["Origin", request.origin]);
        rows.push(["Target", request.targetLabel]);
      }
      for (const [label, value] of rows) {
        const dt = document.createElement("dt");
        dt.textContent = label;
        const dd = document.createElement("dd");
        // Everything except the origin comes from the page or the agent.
        dd.textContent = label === "Origin" ? value : sanitizeUntrusted(value);
        dl.append(dt, dd);
      }
      if (request.context?.nameMismatch) {
        const warning = document.createElement("dd");
        warning.className = "mismatch";
        warning.textContent =
          "Warning: the accessible name and the visible text differ. The element may be showing different text than it announces to assistive tools and agents.";
        dl.append(warning);
      }
      const dtReason = document.createElement("dt");
      dtReason.textContent = "Agent says";
      const ddReason = document.createElement("dd");
      ddReason.className = "agent-reason";
      const reasonLabel = document.createElement("span");
      reasonLabel.className = "untrusted-tag";
      reasonLabel.textContent = "untrusted";
      const reasonText = document.createElement("span");
      reasonText.textContent = sanitizeUntrusted(request.reason);
      ddReason.append(reasonLabel, reasonText);
      dl.append(dtReason, ddReason);
      const countdown = document.createElement("dd");
      countdown.className = "countdown";
      const deadline = request.requestedAt + request.timeoutMs;
      const update = () => {
        const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        countdown.textContent = remaining > 0 ? `auto-deny in ${remaining}s` : "expired";
      };
      update();
      const timer = setInterval(update, 1000);
      const existing = countdowns.get(request.id);
      if (existing) clearInterval(existing);
      countdowns.set(request.id, timer);
      const dtTimeout = document.createElement("dt");
      dtTimeout.textContent = "Timeout";
      dl.append(dtTimeout, countdown);

      const actions = document.createElement("div");
      actions.className = "actions";
      const respond = (approved: boolean, grantMinutes?: number, markAsCommit?: boolean) => {
        void resolveOne(request, approved, grantMinutes, markAsCommit);
      };
      const approve = document.createElement("button");
      approve.className = "primary";
      approve.textContent = "Approve once";
      approve.addEventListener("click", () => respond(true));
      const deny = document.createElement("button");
      deny.className = "secondary";
      deny.textContent = "Deny";
      deny.addEventListener("click", () => respond(false));
      actions.append(approve, deny);
      if (request.risk !== "commit" && request.risk !== "navigation") {
        const learn = document.createElement("button");
        learn.className = "secondary";
        learn.textContent = "Deny & treat as commit";
        learn.title = "Deny this action and add this target label to the commit patterns";
        learn.addEventListener("click", () => respond(false, undefined, true));
        actions.append(learn);
      }
      if (request.risk !== "commit" && request.risk !== "navigation" && request.grantMinutes > 0) {
        const grant = document.createElement("button");
        grant.className = "secondary";
        grant.textContent = `Allow ${request.risk} here for ${request.grantMinutes} min`;
        grant.addEventListener("click", () => respond(true, request.grantMinutes));
        actions.append(grant);
      }
      card.append(head, dl, actions);
      container.append(card);
    }
  }
}

function renderTabs(tabs: AttachedTabInfo[], taint: string[], connected = true): void {
  const container = el("tabs");
  container.replaceChildren();
  el("tabs-empty").classList.toggle("hidden", tabs.length > 0);
  el("tabs-empty").textContent = tabsEmptyMessage(connected);
  el("taint").textContent = taint.length > 0 ? taint.join(", ") : "none";
  for (const tab of tabs) {
    const card = document.createElement("div");
    card.className = "tab-card";
    const meta = document.createElement("div");
    meta.className = "meta";
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = tab.title;
    const origin = document.createElement("div");
    origin.className = "origin small";
    origin.textContent = tab.origin;
    meta.append(title, origin);
    const detach = document.createElement("button");
    detach.className = "secondary small";
    detach.textContent = "Detach";
    detach.addEventListener("click", () => void send({ type: "chaperone:detach", tabId: tab.tabId }).then(refresh));
    card.append(meta, detach);
    container.append(card);
  }
  el("agent-badge").textContent = agentBadgeLabel(tabs.length);
  el("agent-badge").classList.toggle("hidden", tabs.length === 0);
  el<HTMLButtonElement>("kill").disabled = tabs.length === 0;
}

function renderPolicy(policy: PolicyConfig): void {
  const list = el("policy-list");
  list.replaceChildren();
  const entries: Array<[string, { mode: string; allowCommit: boolean }]> = [
    ["(default)", policy.defaultOrigin],
    ...Object.entries(policy.origins),
  ];
  for (const [origin, entry] of entries) {
    const item = document.createElement("div");
    item.className = "list-item";
    const text = document.createElement("span");
    text.textContent = `${origin} - ${entry.mode}${entry.allowCommit ? " +commit" : ""}`;
    item.append(text);
    if (origin !== "(default)") {
      const remove = document.createElement("button");
      remove.className = "secondary small";
      remove.textContent = "Reset";
      remove.addEventListener("click", () => {
        void (async () => {
          const next = structuredClone(policy);
          delete next.origins[origin];
          await send({ type: "chaperone:set-policy", policy: next });
          await refresh();
        })();
      });
      item.append(remove);
    }
    list.append(item);
  }
  el<HTMLTextAreaElement>("policy-json").value = JSON.stringify(policy, null, 2);
}

function renderStatus(status: string): void {
  const pill = el("status");
  pill.textContent = status;
  pill.className = `pill ${status === "connected" ? "pill-on" : status === "auth-failed" ? "pill-agent" : "pill-off"}`;
}

async function refresh(): Promise<void> {
  const response = await send<StateResponse>({ type: "chaperone:get-state" });
  if (!response.ok) return;
  renderStatus(response.state.status);
  renderTabs(response.state.tabs, response.state.taint, response.state.status === "connected");
  renderPolicy(response.state.policy);
}

el("kill").addEventListener("click", () => void send({ type: "chaperone:detach-all" }).then(refresh));

for (const nav of document.querySelectorAll<HTMLButtonElement>(".nav")) {
  nav.addEventListener("click", () => {
    for (const other of document.querySelectorAll(".nav")) other.classList.toggle("active", other === nav);
    for (const view of document.querySelectorAll<HTMLElement>(".view")) {
      view.classList.toggle("hidden", view.id !== `view-${nav.dataset.view}`);
    }
  });
}

el("policy-save").addEventListener("click", () => {
  void (async () => {
    const origin = el<HTMLInputElement>("policy-origin").value.trim();
    if (!origin) return;
    const mode = el<HTMLSelectElement>("policy-mode").value as "block" | "read-only" | "ask" | "allow";
    const allowCommit = el<HTMLInputElement>("policy-allow-commit").checked;
    const current = await send<StateResponse>({ type: "chaperone:get-state" });
    if (!current.ok) return;
    const policy = structuredClone(current.state.policy);
    policy.origins[origin] = { mode, allowCommit };
    await send({ type: "chaperone:set-policy", policy });
    await refresh();
  })();
});

el("policy-json-save").addEventListener("click", () => {
  void (async () => {
    el("policy-error").textContent = "";
    try {
      const parsed = parsePolicy(JSON.parse(el<HTMLTextAreaElement>("policy-json").value));
      await send({ type: "chaperone:set-policy", policy: parsed });
      await refresh();
    } catch (error) {
      el("policy-error").textContent = error instanceof Error ? error.message : String(error);
    }
  })();
});

el("settings-save").addEventListener("click", () => {
  void (async () => {
    await send({
      type: "chaperone:settings",
      settings: {
        serverUrl: el<HTMLInputElement>("server-url").value.trim() || "ws://127.0.0.1:47100",
        authToken: el<HTMLInputElement>("auth-token").value.trim(),
      },
    });
    el<HTMLInputElement>("auth-token").value = "";
    await refresh();
  })();
});

void (async () => {
  const settings = (await send<{ ok: boolean; settings: { serverUrl: string } }>({
    type: "chaperone:settings",
  })) as { ok: boolean; settings: { serverUrl: string; authToken: string } };
  if (settings.ok) el<HTMLInputElement>("server-url").value = settings.settings.serverUrl;
  await refresh();
})();

chrome.runtime.onMessage.addListener((message: { type?: string; approvals?: ApprovalRequest[] }) => {
  if (message?.type === "chaperone:approvals-changed" && message.approvals) {
    approvals = message.approvals;
    renderApprovals();
  }
  if (message?.type === "chaperone:state") void refresh();
});
