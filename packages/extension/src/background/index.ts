import {
  RateLimiter,
  DEFAULT_POLICY,
  validateServerUrl,
  type ApprovalResponse,
  type RiskClass,
} from "@chaperone/shared";
import { cancelAllApprovals, resolveApproval, setApprovalForwarder } from "./approvals";
import { executeTool } from "./executor";
import {
  addGrant,
  checkSessionEpoch,
  clearGrants,
  clearTaint,
  loadPolicy,
  loadTaint,
  savePolicy,
} from "./policy-state";
import {
  ensureOriginPermission,
  loadAttachedTabs,
  originOf,
  saveAttachedTabs,
  toAttachedTab,
  type AttachedTab,
} from "./tabs";
import { WsClient, type ExtensionSettings } from "./ws-client";
import { verifyFrameOrigin } from "./frame-origin";
import { decideOriginChange } from "./origin-change";
import type { ContentRequest, ContentResponse } from "../content/content";

const SETTINGS_KEY = "chaperone:settings";
const DEFAULT_SERVER_URL = "ws://127.0.0.1:47100";

// Issued at module evaluation, before any message listener can run: content
// scripts must never be able to read storage, even in the first moments of a
// worker's life. Startup awaits this before touching storage.
const storageReady: Promise<void> = (async () => {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  await chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
})();

const limiter = new RateLimiter();
// Links seen in each tab's last snapshot, so navigate can distinguish a
// typed URL from one the agent actually saw on the page.
const snapshotLinks = new Map<number, Set<string>>();
let attachedTabs: AttachedTab[] = [];
// Starts at zero so a restarted worker re-evaluates idle time from the
// persisted attachment timestamps instead of resetting the clock to now.
let lastActivity = 0;
let ws: WsClient | undefined;
let connectionStatus: "connected" | "disconnected" | "auth-failed" = "disconnected";

async function loadSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = stored[SETTINGS_KEY] as Partial<ExtensionSettings> | undefined;
  return {
    serverUrl: settings?.serverUrl ?? DEFAULT_SERVER_URL,
    authToken: settings?.authToken ?? "",
  };
}

function broadcastState(): void {
  void chrome.runtime
    .sendMessage({
      type: "chaperone:state",
      state: { tabs: attachedTabs, status: connectionStatus },
    })
    .catch(() => {});
}

async function ensureWs(): Promise<WsClient> {
  if (ws) return ws;
  const settings = await loadSettings();
  ws = new WsClient(settings, {
    onStatus: (status) => {
      connectionStatus = status;
      broadcastState();
      if (status === "connected") ws?.sendTabs(attachedTabs);
    },
    onToolCall: (requestId, tool, args) => {
      void handleToolCall(requestId, tool, args);
    },
  });
  setApprovalForwarder((request) => ws?.sendApprovalRequest(request));
  ws.connect();
  return ws;
}

async function handleToolCall(requestId: string, tool: string, args: Record<string, unknown>): Promise<void> {
  lastActivity = Date.now();
  const client = ws;
  if (!client) return;
  if (tool === "detach") {
    const tabId = typeof args.tab === "number" ? args.tab : attachedTabs[0]?.tabId;
    if (tabId !== undefined) await detachTab(tabId);
  }
  const actsOnTab = tool === "click" || tool === "press_key";
  // Popups can chain (each new tab becomes the next one's opener), so the
  // reliable signal is "a tab that did not exist before this action".
  const tabsBefore = actsOnTab ? new Set((await chrome.tabs.query({})).map((tab) => tab.id)) : undefined;
  const outcome = await executeTool(
    {
      tabs: () => attachedTabs,
      policy: loadPolicy,
      masking: async () => (await loadPolicy()).masking,
      sendToTab,
      limiter,
      recordLinks: (tabId, urls) => snapshotLinks.set(tabId, new Set(urls)),
      knownLink: (tabId, url) => snapshotLinks.get(tabId)?.has(url) ?? false,
      llmClassify: (target) => (ws ? ws.classifyTarget(target) : Promise.resolve(undefined)),
    },
    tool,
    args,
  );
  if (outcome.ok) {
    if (actsOnTab && tabsBefore) {
      // Popup creation is asynchronous; poll briefly instead of guessing timing.
      const deadline = Date.now() + 1000;
      let opened = await newTabsSince(tabsBefore);
      while (opened.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        opened = await newTabsSince(tabsBefore);
      }
      if (opened.length > 0) {
        client.sendToolResult(requestId, true, {
          ...outcome.data,
          result: {
            ...(typeof outcome.data.result === "object" && outcome.data.result !== null
              ? outcome.data.result
              : { detail: outcome.data.result }),
            popupNotice: `${opened.length} new tab(s) were opened by the page and are NOT attached; they cannot be operated. Ask the user to attach one if needed.`,
            openedTabIds: opened,
          },
        });
        return;
      }
    }
    client.sendToolResult(requestId, true, outcome.data);
  } else client.sendToolResult(requestId, false, outcome.error);
  broadcastState();
}

async function newTabsSince(before: Set<number | undefined>): Promise<number[]> {
  const tabs = await chrome.tabs.query({});
  return tabs
    .filter((tab) => tab.id !== undefined && !before.has(tab.id) && !attachedTabs.some((entry) => entry.tabId === tab.id))
    .map((tab) => tab.id!);
}

async function sendToTab(tabId: number, request: ContentRequest): Promise<ContentResponse> {
  const tab = attachedTabs.find((entry) => entry.tabId === tabId);
  if (!tab) throw new Error(`tab ${tabId} is not attached`);
  let response: (ContentResponse & { frameOrigin?: string }) | undefined;
  try {
    response = (await chrome.tabs.sendMessage(tabId, request, { frameId: 0 })) as ContentResponse & { frameOrigin?: string };
  } catch {
    // The content script may be missing after a reload; inject once and retry.
    await injectContent(tabId);
    response = (await chrome.tabs.sendMessage(tabId, request, { frameId: 0 })) as ContentResponse & { frameOrigin?: string };
  }
  // The origin comes from the frame that answered, never from the tab's URL.
  verifyFrameOrigin(response.frameOrigin, tab.origin);
  return response;
}

async function attachTab(tabId: number): Promise<AttachedTab | undefined> {
  const tab = await chrome.tabs.get(tabId);
  const attached = toAttachedTab(tab);
  if (!attached) return undefined;
  const granted = await ensureOriginPermission(attached.origin);
  if (!granted) return undefined;
  if (attachedTabs.some((entry) => entry.tabId === tabId)) return attachedTabs.find((entry) => entry.tabId === tabId);
  attachedTabs.push(attached);
  await saveAttachedTabs(attachedTabs);
  await injectContent(tabId);
  lastActivity = Date.now();
  broadcastState();
  ws?.sendTabs(attachedTabs);
  return attached;
}

async function injectContent(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["content.js"] });
  } catch {
    // Already injected, or a restricted page; sendToTab surfaces real errors.
  }
}

async function detachTab(tabId: number): Promise<void> {
  attachedTabs = attachedTabs.filter((entry) => entry.tabId !== tabId);
  snapshotLinks.delete(tabId);
  await saveAttachedTabs(attachedTabs);
  broadcastState();
  ws?.sendTabs(attachedTabs);
}

async function detachAll(): Promise<number[]> {
  const ids = attachedTabs.map((tab) => tab.tabId);
  attachedTabs = [];
  await saveAttachedTabs(attachedTabs);
  cancelAllApprovals();
  await clearGrants();
  await clearTaint();
  broadcastState();
  ws?.sendTabs(attachedTabs);
  return ids;
}

async function idleCheck(): Promise<void> {
  const policy = await loadPolicy();
  if (policy.idleTimeoutMs <= 0 || attachedTabs.length === 0) return;
  // After a worker restart, lastActivity is rebuilt from persisted state so an
  // idle attachment cannot outlive the timeout just because the worker died.
  const newest = Math.max(lastActivity, ...attachedTabs.map((tab) => tab.attachedAt));
  if (Date.now() - newest > policy.idleTimeoutMs) {
    await detachAll();
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
});

chrome.action.onClicked.addListener((tab) => {
  if (tab.windowId !== undefined) void chrome.sidePanel.open({ windowId: tab.windowId });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  const entry = attachedTabs.find((tab) => tab.tabId === tabId);
  if (!entry) return;
  if (changeInfo.url) {
    const action = decideOriginChange(entry, changeInfo.url, attachedTabs);
    if (action.kind === "detach") {
      void detachTab(tabId);
      return;
    }
    entry.url = action.url;
    if (action.kind === "repoint") {
      // The tab is now on another attached origin; policy is evaluated per
      // origin at action time, and taint is global, so it is kept.
      entry.origin = action.origin;
      snapshotLinks.delete(tabId);
    }
    void saveAttachedTabs(attachedTabs);
    broadcastState();
    ws?.sendTabs(attachedTabs);
  }
  if (changeInfo.status === "complete") void injectContent(tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (attachedTabs.some((tab) => tab.tabId === tabId)) void detachTab(tabId);
});

chrome.permissions.onRemoved.addListener((removed) => {
  const origins = removed.origins ?? [];
  for (const pattern of origins) {
    const tab = attachedTabs.find((entry) => {
      try {
        return pattern.includes(new URL(entry.origin).hostname);
      } catch {
        return false;
      }
    });
    if (tab) void detachTab(tab.tabId);
  }
});

// Extension UI pages (popup, side panel) send with an extension URL. Content
// scripts send with the page's own URL, so this rejects them.
function isExtensionUi(sender: chrome.runtime.MessageSender): boolean {
  return typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL(""));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object" || typeof message.type !== "string") return false;
  const uiOnly = new Set([
    "chaperone:attach-active",
    "chaperone:resolve-approval",
    "chaperone:settings",
    "chaperone:set-policy",
    "chaperone:grant",
  ]);
  if (uiOnly.has(message.type as string) && !isExtensionUi(sender)) {
    sendResponse({ ok: false, error: "this message is only accepted from extension UI" });
    return false;
  }
  switch (message.type as string) {
    case "chaperone:attach-active": {
      const tabId = (message.tabId ?? sender.tab?.id) as number | undefined;
      if (tabId === undefined) {
        sendResponse({ ok: false, error: "no active tab" });
        return false;
      }
      void attachTab(tabId)
        .then((attached) => sendResponse({ ok: attached !== undefined, attached }))
        .catch((error: unknown) =>
          sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }),
        );
      return true;
    }
    case "chaperone:detach": {
      void detachTab(message.tabId as number).then(() => sendResponse({ ok: true }));
      return true;
    }
    case "chaperone:detach-all": {
      void detachAll().then((ids) => sendResponse({ ok: true, detached: ids }));
      return true;
    }
    case "chaperone:get-state": {
      void (async () => {
        const policy = await loadPolicy();
        sendResponse({
          ok: true,
          state: { tabs: attachedTabs, status: connectionStatus, policy, taint: await loadTaint() },
        });
      })();
      return true;
    }
    case "chaperone:resolve-approval": {
      resolveApproval(message.response as ApprovalResponse);
      sendResponse({ ok: true });
      return false;
    }
    case "chaperone:settings": {
      void (async () => {
        if (message.settings) {
          const candidate = message.settings as { serverUrl?: string; authToken?: string };
          const urlCheck = validateServerUrl(candidate.serverUrl ?? "");
          if (!urlCheck.ok) {
            sendResponse({ ok: false, error: `serverUrl rejected: ${urlCheck.reason}` });
            return;
          }
          await chrome.storage.local.set({ [SETTINGS_KEY]: message.settings });
          ws?.disconnect();
          ws = undefined;
          await ensureWs();
        }
        // The token is write-only: the UI sets it but never reads it back.
        sendResponse({ ok: true, settings: { serverUrl: (await loadSettings()).serverUrl } });
      })();
      return true;
    }
    case "chaperone:set-policy": {
      void (async () => {
        await savePolicy(message.policy ?? DEFAULT_POLICY);
        sendResponse({ ok: true });
      })();
      return true;
    }
    case "chaperone:grant": {
      void (async () => {
        const { origin, risk, minutes } = message as { origin: string; risk: RiskClass; minutes: number };
        await addGrant(origin, risk, minutes);
        sendResponse({ ok: true });
      })();
      return true;
    }
    default:
      return false;
  }
});

void (async () => {
  await storageReady;
  attachedTabs = await loadAttachedTabs();
  // Taint and grants live in session storage, which a browser restart clears.
  // If the epoch is gone, the safety state attached to these tabs is gone too,
  // so the attachments are dropped rather than resumed without it.
  const epoch = await checkSessionEpoch();
  if (epoch === "restarted" && attachedTabs.length > 0) {
    attachedTabs = [];
    await saveAttachedTabs(attachedTabs);
  }
  await ensureWs();
  setInterval(() => void idleCheck(), 30_000);
})();

