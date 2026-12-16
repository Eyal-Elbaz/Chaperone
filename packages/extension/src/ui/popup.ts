import { sanitizeUntrusted, type AttachedTabInfo } from "@chaperone/shared";

interface StateResponse {
  ok: boolean;
  state: { tabs: AttachedTabInfo[]; status: "connected" | "disconnected" | "auth-failed" };
}

async function send<T>(message: Record<string, unknown>): Promise<T> {
  return chrome.runtime.sendMessage(message) as Promise<T>;
}

function el<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing #${id}`);
  return element as T;
}

function renderTabs(tabs: AttachedTabInfo[]): void {
  const container = el("tabs");
  container.replaceChildren();
  for (const tab of tabs) {
    const card = document.createElement("div");
    card.className = "tab-card";
    const meta = document.createElement("div");
    meta.className = "meta";
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = sanitizeUntrusted(tab.title);
    const origin = document.createElement("div");
    origin.className = "origin small";
    origin.textContent = tab.origin;
    meta.append(title, origin);
    const detach = document.createElement("button");
    detach.className = "secondary small";
    detach.textContent = "Detach";
    detach.addEventListener("click", () => {
      void send({ type: "chaperone:detach", tabId: tab.tabId }).then(refresh);
    });
    card.append(meta, detach);
    container.append(card);
  }
  el<HTMLButtonElement>("detach").disabled = tabs.length === 0;
  el<HTMLButtonElement>("kill").disabled = tabs.length === 0;
}

function renderStatus(status: string): void {
  const pill = el("status");
  pill.textContent = status;
  pill.className = `pill ${status === "connected" ? "pill-on" : status === "auth-failed" ? "pill-agent" : "pill-off"}`;
  el("hint").textContent =
    status === "auth-failed"
      ? "Server rejected the token. Paste the token from ~/.local/share/chaperone/token in the side panel settings."
      : status === "disconnected"
        ? "MCP server not reachable. Start it from your agent client."
        : "Connected to the MCP server.";
}

async function refresh(): Promise<void> {
  const response = await send<StateResponse>({ type: "chaperone:get-state" });
  if (!response.ok) return;
  renderTabs(response.state.tabs);
  renderStatus(response.state.status);
}

el("attach").addEventListener("click", () => {
  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return;
    const response = await send<{ ok: boolean }>({ type: "chaperone:attach-active", tabId: tab.id });
    el("hint").textContent = response.ok
      ? "Tab attached. The agent can now operate it within policy."
      : "Could not attach: the page is not an http(s) page or the permission was declined.";
    await refresh();
  })();
});

el("detach").addEventListener("click", () => {
  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) await send({ type: "chaperone:detach", tabId: tab.id });
    await refresh();
  })();
});

el("kill").addEventListener("click", () => {
  void send({ type: "chaperone:detach-all" }).then(refresh);
});

el("open-panel").addEventListener("click", () => {
  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.windowId !== undefined) {
      await chrome.sidePanel.open({ windowId: tab.windowId });
      window.close();
    }
  })();
});

chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message?.type === "chaperone:state") void refresh();
});

void refresh();
