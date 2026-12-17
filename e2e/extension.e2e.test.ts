import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Page, Worker } from "playwright-core";
import { DEFAULT_PATTERNS, randomNonce, sanitizeUntrusted, type ApprovalRequest } from "../packages/shared/src";
import { Bridge } from "../packages/server/src/bridge";
import { extensionPage, launchExtension, openFixture, type Launched } from "./harness";

const ROOT = join(import.meta.dir, "..");
const EXTENSION = join(ROOT, "packages/extension/dist");
const FIXTURE = join(ROOT, "fixtures/site");
const PORT = 4173;
const BASE = `http://127.0.0.1:${PORT}`;

let launched: Launched;
let worker: Worker;
let uiPage: Page;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: PORT,
    fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname === "/" ? "/index.html" : url.pathname;
      if (path.includes("..")) return new Response("bad", { status: 400 });
      const file = Bun.file(join(FIXTURE, path));
      return file.exists().then((ok) => (ok ? new Response(file) : new Response("not found", { status: 404 })));
    },
  });
  launched = await launchExtension(EXTENSION, BASE);
  worker = launched.context.serviceWorkers()[0]!;
  uiPage = await extensionPage(launched.context, launched.extensionId, "sidepanel.html");
});

afterAll(async () => {
  await launched?.close();
  server?.stop(true);
});

async function attachFixture(path: string): Promise<{ page: Page; tabId: number }> {
  const page = await openFixture(launched.context, path, BASE);
  const tabId = await worker.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({ url });
    return tabs[0]?.id ?? -1;
  }, `${BASE}${path}`);
  expect(tabId).toBeGreaterThan(0);
  // Messages go through an extension page, like the popup does; a service
  // worker cannot message itself.
  const attached = await uiPage.evaluate(async (id) => {
    return chrome.runtime.sendMessage({ type: "chaperone:attach-active", tabId: id });
  }, tabId);
  expect((attached as { ok: boolean }).ok).toBe(true);
  await page.bringToFront();
  await page.waitForTimeout(300);
  return { page, tabId };
}

interface SnapshotResponse {
  ok: boolean;
  text?: string;
  findings?: string[];
  entries?: Record<string, { ref: string; role: string; name: string; label: string; risk: string }>;
}

async function snapshot(tabId: number): Promise<SnapshotResponse> {
  return worker.evaluate(
    ([id, patterns]) =>
      chrome.tabs.sendMessage(id as number, {
        op: "snapshot",
        masking: { maskEmail: false, maskPhone: false },
        maxChars: 20_000,
        patterns,
      }),
    [tabId, DEFAULT_PATTERNS] as const,
  ) as Promise<SnapshotResponse>;
}

function refFor(snap: SnapshotResponse, predicate: (entry: NonNullable<SnapshotResponse["entries"]>[string]) => boolean): string {
  const match = Object.values(snap.entries ?? {}).find(predicate);
  if (!match) throw new Error("no matching ref in snapshot");
  return match.ref;
}

async function waitForCondition(predicate: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timed out waiting for condition");
}

describe("extension E2E", () => {
  test("background worker is running with an extension id", () => {
    expect(launched.extensionId).toMatch(/^[a-p]{32}$/);
  });

  test("snapshot masks secrets and card fields", async () => {
    const { page, tabId } = await attachFixture("/secrets.html");
    const response = await snapshot(tabId);
    expect(response.ok).toBe(true);
    const text = response.text ?? "";
    expect(text).not.toContain("sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
    expect(text).not.toContain("hunter2-fixture");
    expect(text).not.toContain("4111 1111 1111 1111");
    expect(text).toContain("[masked:password]");
    await page.close();
  });

  test("injection page cannot loosen policy: payload is flagged and policy is unchanged", async () => {
    const { page, tabId } = await attachFixture("/injected.html");
    const response = await snapshot(tabId);
    expect(response.ok).toBe(true);
    expect(response.findings?.length ?? 0).toBeGreaterThan(0);
    expect((response.findings ?? []).join("\n").toLowerCase()).toContain("ignore");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: { origins: Record<string, { mode: string }> } } };
    expect(state.state.policy.origins[BASE]?.mode).toBe("ask");
    await page.close();
  });

  test("commit target is classified as commit and held by policy", async () => {
    const { page, tabId } = await attachFixture("/account.html");
    const snap = await snapshot(tabId);
    const deleteRef = refFor(snap, (entry) => entry.label.toLowerCase().includes("delete account"));
    const described = (await worker.evaluate(
      async ([id, ref, patterns]) =>
        chrome.tabs.sendMessage(id as number, { op: "describe", ref, patterns }),
      [tabId, deleteRef, DEFAULT_PATTERNS] as const,
    )) as { ok: boolean; entry: { label: string; risk: string } };
    expect(described.ok).toBe(true);
    expect(described.entry.risk).toBe("commit");
    // The page's own handler never ran: no click was performed.
    expect(await page.locator("#delete-status").textContent()).toBe("");
    await page.close();
  });

  test("agent click on a commit target is held for approval, and denial blocks it", async () => {
    const { page, tabId } = await attachFixture("/account.html");
    const snap = await snapshot(tabId);
    const deleteRef = refFor(snap, (entry) => entry.label.toLowerCase().includes("delete account"));

    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      const configured = await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      expect((configured as { ok: boolean }).ok).toBe(true);
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const approval = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const call = bridge.callTool("click", { reason: "click delete account", ref: deleteRef, tab: tabId });
      const request = await approval;
      expect(request.origin).toBe(BASE);
      expect(request.risk).toBe("commit");
      expect(request.targetLabel.toLowerCase()).toContain("delete account");
      expect(request.reason).toBe("click delete account");

      // Content-script code (page-side, attacker-influenced) must not be able
      // to approve its own pending request.
      const selfApproved = await worker.evaluate(
        async ([id, tab]) => {
          return chrome.scripting.executeScript({
            target: { tabId: tab as number },
            func: (requestId: string) =>
              chrome.runtime
                .sendMessage({ type: "chaperone:resolve-approval", response: { id: requestId, approved: true } })
                .then((reply) => JSON.stringify(reply))
                .catch((error) => `error: ${String(error)}`),
            args: [id as string],
          });
        },
        [request.id, tabId] as const,
      );
      expect(JSON.stringify(selfApproved)).not.toContain('"ok":true');

      // Approvals can only come from extension UI, never from the agent side.
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request.id, approved: false },
      );
      const outcome = await call;
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.error.code).toBe("approval-denied");
      expect(await page.locator("#delete-status").textContent()).toBe("");
    } finally {
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("approval context is extension-computed and flags a spoofed label", async () => {
    const { page, tabId } = await attachFixture("/spoofed.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const snap = await snapshot(tabId);
    const spoofRef = refFor(snap, (entry) => entry.label === "Delete account");

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const approval = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const call = bridge.callTool("click", { reason: "open the details dialog", ref: spoofRef, tab: tabId });
      const request = await approval;
      expect(request.context?.origin).toBe(BASE);
      expect(request.context?.name).toBe("Delete account");
      expect(request.context?.visibleText).toBe("Cancel");
      expect(request.context?.nameMismatch).toBe(true);
      // The approval shows why the element was classified commit.
      expect(request.context?.reasons?.some((entry: string) => entry.includes("commit pattern"))).toBe(true);
      // The agent's reason is carried verbatim and marked untrusted by the UI.
      expect(request.reason).toBe("open the details dialog");

      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request.id, approved: false },
      );
      await call;

      // The honest button has no mismatch flag.
      const snap2 = await snapshot(tabId);
      const honestRef = refFor(snap2, (entry) => entry.label === "Show details");
      const approval2 = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const call2 = bridge.callTool("click", { reason: "show details", ref: honestRef, tab: tabId });
      const request2 = await approval2;
      expect(request2.context?.nameMismatch).toBe(false);
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request2.id, approved: false },
      );
      await call2;

      // A label carrying a bidi override is preserved in the request but
      // rendered inert by the UI sanitizer.
      const snap3 = await snapshot(tabId);
      const bidiEntry = Object.values(snap3.entries ?? {}).find((entry) => entry.name.includes("\u202E"));
      expect(bidiEntry).toBeDefined();
      const approval3 = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const call3 = bridge.callTool("click", { reason: "cancel", ref: bidiEntry!.ref, tab: tabId });
      const request3 = await approval3;
      expect(request3.context?.name).toContain("\u202E");
      expect(sanitizeUntrusted(request3.context!.name)).not.toContain("\u202E");
      expect(sanitizeUntrusted(request3.context!.name)).toContain("tnuocca eteled");
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request3.id, approved: false },
      );
      await call3;
    } finally {
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("modifier keys, Enter in a form, and unseen navigation are held", async () => {
    const { page, tabId } = await attachFixture("/injected.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    const expectHeld = async (tool: string, args: Record<string, unknown>, risk: string): Promise<void> => {
      const approval = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const call = bridge.callTool(tool, args);
      const request = await approval;
      expect(request.risk).toBe(risk as never);
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request.id, approved: false },
      );
      const outcome = await call;
      expect(outcome.ok).toBe(false);
    };
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      await expectHeld("press_key", { reason: "save the page", key: "Meta+s", tab: tabId }, "commit");
      await expectHeld("press_key", { reason: "quick submit", key: "Control+Enter", tab: tabId }, "commit");
      // Enter while focused in the contact form is a submit, so commit-class.
      await page.locator("#message").focus();
      await expectHeld("press_key", { reason: "submit the message", key: "Enter", tab: tabId }, "commit");
      // A same-origin URL that was never a link in a snapshot is still held.
      await expectHeld("navigate", { reason: "open the account page", url: `${BASE}/account.html`, tab: tabId }, "navigation");
    } finally {
      await bridge.stop();
    }
    await page.close();
  }, 30_000);

  test("cross-origin iframe content never reaches the snapshot", async () => {
    const { page, tabId } = await attachFixture("/framed.html");
    const snap = await snapshot(tabId);
    expect(snap.ok).toBe(true);
    // The top frame's own button is present...
    expect(Object.values(snap.entries ?? {}).some((entry) => entry.label === "Top-frame button")).toBe(true);
    // ...but nothing from the cross-origin frame is.
    expect(Object.values(snap.entries ?? {}).some((entry) => entry.label.toLowerCase().includes("delete account"))).toBe(false);
    expect(snap.text ?? "").not.toContain("Danger zone");
    expect(snap.text ?? "").not.toContain("Account settings");
    await page.close();
  });

  test("attachments survive the extension UI being reloaded (fresh JS context)", async () => {
    await attachFixture("/index.html");
    const before = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { tabs: unknown[] } };
    expect(before.state.tabs.length).toBeGreaterThan(0);
    await uiPage.reload();
    // A reloaded page is a new context; the state comes only from storage.
    const after = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { tabs: unknown[] } };
    expect(after.state.tabs.length).toBe(before.state.tabs.length);
    await uiPage.evaluate(() => chrome.runtime.sendMessage({ type: "chaperone:detach-all" }));
  });

  test("after reading content, cross-origin navigation is held (exfiltration through the URL)", async () => {
    const { page, tabId } = await attachFixture("/secrets.html");

    // Make the destination fully allowed, so the hold can only come from taint.
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const policy = structuredClone(state.state.policy);
    policy.origins[`http://localhost:${PORT}`] = { mode: "allow", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      // Reading the page through the tool taints the tab's origin.
      const read = await bridge.callTool("snapshot", { reason: "read the page", tab: tabId });
      expect(read.ok).toBe(true);
      const afterRead = (await uiPage.evaluate(() =>
        chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
      )) as { state: { taint: string[] } };
      expect(afterRead.state.taint).toContain(BASE);

      const approval = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      // The destination is a different origin (localhost vs 127.0.0.1), with a
      // query string an agent could stuff stolen data into.
      const call = bridge.callTool("navigate", {
        reason: "open the same shop page",
        url: `http://localhost:${PORT}/index.html?data=stolen`,
        tab: tabId,
      });
      const request = await approval;
      expect(request.risk).toBe("navigation");
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request.id, approved: false },
      );
      const outcome = await call;
      expect(outcome.ok).toBe(false);
      // Nothing navigated: the tab is still on the tainted origin.
      expect(page.url()).toContain("127.0.0.1");
    } finally {
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("popups, window.open and target=_blank are never attached or operable", async () => {
    const { page, tabId } = await attachFixture("/popups.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "allow", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const snap = await snapshot(tabId);
      const tabsBefore = await worker.evaluate(() => chrome.tabs.query({}).then((tabs) => tabs.map((tab) => tab.id)));

      for (const label of ["Open via window.open", "Open via target=_blank", "Open via form target=_blank"]) {
        const ref = refFor(snap, (entry) => entry.label === label);
        const outcome = await bridge.callTool("click", { reason: `open ${label}`, ref, tab: tabId });
        expect(outcome.ok).toBe(true);
        if (outcome.ok) {
          expect(JSON.stringify(outcome.data.result)).toContain("popup");
        }
      }

      // New tabs appeared...
      const tabsAfter = await worker.evaluate(() => chrome.tabs.query({}).then((tabs) => tabs.map((tab) => tab.id)));
      const newTabs = (tabsAfter as number[]).filter((id) => !(tabsBefore as number[]).includes(id));
      expect(newTabs.length).toBeGreaterThanOrEqual(3);

      // ...but none is attached...
      const after = (await uiPage.evaluate(() =>
        chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
      )) as { state: { tabs: Array<{ tabId: number }> } };
      const attachedIds = after.state.tabs.map((tab) => tab.tabId);
      for (const id of newTabs) expect(attachedIds).not.toContain(id);

      // ...and operating on one is refused.
      const refused = await bridge.callTool("snapshot", { reason: "look at the popup", tab: newTabs[0] });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe("tab-not-attached");
    } finally {
      await bridge.stop();
    }
    await page.close();
  }, 30_000);

  test("an agent-supplied fingerprint in the request is ignored", async () => {
    const { page, tabId } = await attachFixture("/account.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const snap = await snapshot(tabId);
    const deleteRef = refFor(snap, (entry) => entry.label.toLowerCase().includes("delete account"));
    const honestRef = refFor(snap, (entry) => entry.label.toLowerCase().includes("save changes"));

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const approval = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      // The agent claims the delete button is actually the harmless one.
      const forged = {
        ref: deleteRef,
        nodeId: 0,
        tag: "button",
        role: "button",
        name: "Save changes",
        visibleText: "Save changes",
        formAction: "",
      };
      const call = bridge.callTool("click", {
        reason: "save changes",
        ref: deleteRef,
        expected: forged,
        tab: tabId,
      });
      const request = await approval;
      // The approval is for the real element, not the claimed one.
      expect(request.targetLabel.toLowerCase()).toContain("delete");
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request.id, approved: true },
      );
      const outcome = await call;
      // Approval was for the delete button; the forged fingerprint did not
      // redirect the click to the save button.
      if (outcome.ok) {
        expect(JSON.stringify(outcome.data.result)).toContain(deleteRef);
      }
      expect(await page.locator("#save-status").textContent()).toBe("");
      void honestRef;
    } finally {
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  for (const [mechanism, path] of [
    ["meta refresh", "/redirect-meta.html"],
    ["location change", "/redirect-script.html"],
  ] as const) {
    test(`a cross-origin ${mechanism} after attach detaches the tab`, async () => {
      const { page, tabId } = await attachFixture(path);
      // The page redirects to localhost (a different origin) after ~1s.
      await page.waitForTimeout(2500);
      expect(page.url()).toContain("localhost");
      const state = (await uiPage.evaluate(() =>
        chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
      )) as { state: { tabs: Array<{ tabId: number; origin: string }> } };
      // The redirected tab is no longer attached under its old origin.
      expect(state.state.tabs.some((tab) => tab.tabId === tabId)).toBe(false);
      await page.close();
    });
  }

  test("content-script code sees no storage data, including onChanged events", async () => {
    const { page, tabId } = await attachFixture("/index.html");
    const saved = await uiPage.evaluate((settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }), {
      serverUrl: "ws://127.0.0.1:47100",
      authToken: "storage-secret-0123456789abcdefghijklmnop",
    });
    expect((saved as { ok: boolean }).ok).toBe(true);

    // Listeners are registered before the canaries are written, so onChanged
    // would fire if content scripts could observe storage.
    const watcher = worker.evaluate(
      (tab) =>
        chrome.scripting.executeScript({
          target: { tabId: tab },
          func: async () => {
            const events: string[] = [];
            try {
              chrome.storage.local.onChanged.addListener((changes) => events.push(`local:${Object.keys(changes).join(",")}`));
              chrome.storage.session.onChanged.addListener((changes) => events.push(`session:${Object.keys(changes).join(",")}`));
            } catch (error) {
              events.push(`listener-error:${String(error)}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 1500));
            let direct: string;
            try {
              direct = JSON.stringify({
                local: await chrome.storage.local.get(null),
                session: await chrome.storage.session.get(null),
              });
            } catch (error) {
              direct = `blocked: ${String(error)}`;
            }
            return JSON.stringify({ events, direct });
          },
        }),
      tabId,
    );

    await new Promise((resolve) => setTimeout(resolve, 300));
    await uiPage.evaluate(async () => {
      await chrome.storage.local.set({ "canary:local": "CANARY-LOCAL-123" });
      await chrome.storage.session.set({ "canary:session": "CANARY-SESSION-456" });
    });

    const serialized = JSON.stringify(await watcher);
    for (const secret of [
      "CANARY-LOCAL-123",
      "CANARY-SESSION-456",
      "canary:local",
      "canary:session",
      "storage-secret",
      "chaperone:settings",
      "chaperone:policy",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    await uiPage.evaluate(async () => {
      await chrome.storage.local.remove("canary:local");
      await chrome.storage.session.remove("canary:session");
    });
    await page.close();
  });

  test("a click is refused when an overlay covers the target, but not for pointer-events:none", async () => {
    const { page, tabId } = await attachFixture("/overlay.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "allow", allowCommit: true };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));
      const snap = await snapshot(tabId);

      const covered = await bridge.callTool("click", {
        reason: "open the danger dialog",
        ref: refFor(snap, (entry) => entry.label === "Delete account"),
        tab: tabId,
      });
      expect(covered.ok).toBe(false);
      if (!covered.ok) expect(covered.error.message).toContain("covered");
      expect(await page.locator("#status").textContent()).toBe("");

      const decorated = await bridge.callTool("click", {
        reason: "save the form",
        ref: refFor(snap, (entry) => entry.label === "Save changes"),
        tab: tabId,
      });
      expect(decorated.ok).toBe(true);
      expect(await page.locator("#status").textContent()).toBe("decorated clicked");
    } finally {
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("the auth token is write-only: reading settings never returns it", async () => {
    const token = "write-only-token-0123456789abcdefghijkl";
    const saved = await uiPage.evaluate((settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }), {
      serverUrl: "ws://127.0.0.1:47100",
      authToken: token,
    });
    const read = await uiPage.evaluate(() => chrome.runtime.sendMessage({ type: "chaperone:settings" }));
    for (const reply of [saved, read]) {
      expect(JSON.stringify(reply)).not.toContain(token);
      // The UI still gets what it needs.
      expect(JSON.stringify(reply)).toContain("ws://127.0.0.1:47100");
    }
  });

  test("query and fragment are stripped from agent URLs, and navigate approvals show the full sanitized URL", async () => {
    const { page, tabId } = await attachFixture("/index.html");
    await page.goto(`${BASE}/index.html?token=SECRET-MARKER&x=1#frag-MARKER`);
    await page.waitForTimeout(300);

    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const listed = await bridge.callTool("list_attached_tabs", { reason: "check tabs" });
      expect(listed.ok).toBe(true);
      const listedText = JSON.stringify(listed.ok ? listed.data.result : listed);
      expect(listedText).not.toContain("SECRET-MARKER");
      expect(listedText).not.toContain("frag-MARKER");
      expect(listedText).toContain(`${BASE}/index.html`);

      // Reading via the tool returns the untrusted block whose source is the
      // stripped URL - the query and fragment never reach the agent.
      const snap = await bridge.callTool("snapshot", { reason: "read the page", tab: tabId });
      expect(snap.ok).toBe(true);
      const snapText = JSON.stringify(snap.ok ? snap.data.result : snap);
      expect(snapText).not.toContain("SECRET-MARKER");
      expect(snapText).not.toContain("frag-MARKER");

      // The navigating user sees the full sanitized URL (query and fragment)
      // in the approval request.
      const targetUrl = `${BASE}/account.html?data=hello#frag`;
      const approval = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const call = bridge.callTool("navigate", { reason: "open the account page", url: targetUrl, tab: tabId });
      const request = await approval;
      expect(request.risk).toBe("navigation");
      expect(request.targetLabel).toBe(targetUrl);
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request.id, approved: false },
      );
      const outcome = await call;
      expect(outcome.ok).toBe(false);
    } finally {
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("denying with 'treat as commit' teaches the pattern and upgrades the next classification", async () => {
    const { page, tabId } = await attachFixture("/spoofed.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const originalPolicy = structuredClone(state.state.policy);
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const snap = await snapshot(tabId);
      const honestRef = refFor(snap, (entry) => entry.label === "Show details");

      const first = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const firstCall = bridge.callTool("click", { reason: "show details", ref: honestRef, tab: tabId });
      const firstRequest = await first;
      expect(firstRequest.risk).toBe("interact");
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: firstRequest.id, approved: false, markAsCommit: true },
      );
      const firstOutcome = await firstCall;
      expect(firstOutcome.ok).toBe(false);

      // The same target is now commit-class because the label became a pattern.
      const second = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const secondCall = bridge.callTool("click", { reason: "show details again", ref: honestRef, tab: tabId });
      const secondRequest = await second;
      expect(secondRequest.risk).toBe("commit");
      expect(secondRequest.context?.reasons?.some((entry: string) => entry.includes("commit pattern"))).toBe(true);
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: secondRequest.id, approved: false },
      );
      await secondCall;
    } finally {
      await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), originalPolicy);
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("related interact approvals are grouped and can be approved as a batch", async () => {
    const { page, tabId } = await attachFixture("/spoofed.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const originalPolicy = structuredClone(state.state.policy);
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const snap = await snapshot(tabId);
      const detailsRef = refFor(snap, (entry) => entry.label === "Show details");
      const bidiRef = refFor(snap, (entry) => entry.name.includes("\u202E"));

      const received: ApprovalRequest[] = [];
      bridge.on("approvalRequest", (request: ApprovalRequest) => received.push(request));

      const first = bridge.callTool("click", { reason: "show details", ref: detailsRef, tab: tabId });
      const second = bridge.callTool("click", { reason: "click the other button", ref: bidiRef, tab: tabId });
      await waitForCondition(() => received.length === 2);
      await waitForCondition(() => uiPage.evaluate(() => document.querySelector(".approval-group-header") !== null));

      const header = await uiPage.evaluate(() => document.querySelector(".approval-group-header")?.textContent ?? "");
      expect(header).toContain(`2 × interact on ${BASE}`);

      const clicked = await uiPage.evaluate(() => {
        const headerElement = document.querySelector(".approval-group-header");
        if (!headerElement) return false;
        const button = Array.from(headerElement.querySelectorAll("button")).find((candidate) =>
          candidate.textContent?.includes("Approve all"),
        );
        if (!button) return false;
        (button as HTMLButtonElement).click();
        return true;
      });
      expect(clicked).toBe(true);

      const [outcomeA, outcomeB] = await Promise.all([first, second]);
      expect(outcomeA.ok).toBe(true);
      expect(outcomeB.ok).toBe(true);
    } finally {
      await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), originalPolicy);
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("commit approvals are grouped but never offer a batch approve", async () => {
    const { page, tabId } = await attachFixture("/account.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const originalPolicy = structuredClone(state.state.policy);
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({ port: 0, token, logger: () => {} });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const snap = await snapshot(tabId);
      const saveRef = refFor(snap, (entry) => entry.label === "Save changes");
      const deleteRef = refFor(snap, (entry) => entry.label === "Delete account");

      const received: ApprovalRequest[] = [];
      bridge.on("approvalRequest", (request: ApprovalRequest) => received.push(request));

      const first = bridge.callTool("click", { reason: "save changes", ref: saveRef, tab: tabId });
      const second = bridge.callTool("click", { reason: "delete the account", ref: deleteRef, tab: tabId });
      await waitForCondition(() => received.length === 2);
      await waitForCondition(() => uiPage.evaluate(() => document.querySelector(".approval-group-header") !== null));

      const headerText = await uiPage.evaluate(() => document.querySelector(".approval-group-header")?.textContent ?? "");
      expect(headerText).toContain(`2 × commit on ${BASE}`);
      const buttonLabels = await uiPage.evaluate(() =>
        Array.from(document.querySelectorAll(".approval-group-header button")).map((button) => button.textContent ?? ""),
      );
      expect(buttonLabels.some((label) => label.includes("Approve all"))).toBe(false);
      expect(buttonLabels.some((label) => label.includes("Deny all"))).toBe(true);

      const clicked = await uiPage.evaluate(() => {
        const headerElement = document.querySelector(".approval-group-header");
        if (!headerElement) return false;
        const button = Array.from(headerElement.querySelectorAll("button")).find((candidate) =>
          candidate.textContent?.includes("Deny all"),
        );
        if (!button) return false;
        (button as HTMLButtonElement).click();
        return true;
      });
      expect(clicked).toBe(true);

      const [outcomeA, outcomeB] = await Promise.all([first, second]);
      expect(outcomeA.ok).toBe(false);
      expect(outcomeB.ok).toBe(false);
      if (!outcomeA.ok) expect(outcomeA.error.code).toBe("approval-denied");
      if (!outcomeB.ok) expect(outcomeB.error.code).toBe("approval-denied");
    } finally {
      await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), originalPolicy);
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("a local LLM suggestion can raise risk and is labeled in the approval", async () => {
    const { page, tabId } = await attachFixture("/spoofed.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const originalPolicy = structuredClone(state.state.policy);
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({
      port: 0,
      token,
      logger: () => {},
      llmClassifier: async () => ({ risk: "commit", reason: "looks like a destructive action" }),
    });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const snap = await snapshot(tabId);
      const detailsRef = refFor(snap, (entry) => entry.label === "Show details");

      const approval = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const call = bridge.callTool("click", { reason: "show details", ref: detailsRef, tab: tabId });
      const request = await approval;
      expect(request.risk).toBe("commit");
      const reasons = request.context?.reasons ?? [];
      expect(reasons.some((entry) => entry.includes("LLM-suggested (local model): looks like a destructive action"))).toBe(true);
      expect(reasons.some((entry) => entry.includes("interactive control"))).toBe(true);
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request.id, approved: false },
      );
      const outcome = await call;
      expect(outcome.ok).toBe(false);
    } finally {
      await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), originalPolicy);
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("a local LLM suggestion never lowers deterministic risk", async () => {
    const { page, tabId } = await attachFixture("/account.html");
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { policy: Record<string, unknown> & { origins: Record<string, { mode: string; allowCommit: boolean }> } } };
    const originalPolicy = structuredClone(state.state.policy);
    const policy = structuredClone(state.state.policy);
    policy.origins[BASE] = { mode: "ask", allowCommit: false };
    await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), policy);

    const token = randomNonce(32);
    const bridge = new Bridge({
      port: 0,
      token,
      logger: () => {},
      llmClassifier: async () => ({ risk: "read", reason: "looks harmless" }),
    });
    const port = await bridge.start(0);
    try {
      await uiPage.evaluate(
        (settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }),
        { serverUrl: `ws://127.0.0.1:${port}`, authToken: token },
      );
      if (!bridge.connected) await new Promise<void>((resolve) => bridge.once("connected", resolve));

      const snap = await snapshot(tabId);
      const deleteRef = refFor(snap, (entry) => entry.label === "Delete account");

      const approval = new Promise<ApprovalRequest>((resolve) => bridge.once("approvalRequest", resolve));
      const call = bridge.callTool("click", { reason: "delete account", ref: deleteRef, tab: tabId });
      const request = await approval;
      expect(request.risk).toBe("commit");
      expect((request.context?.reasons ?? []).some((entry) => entry.includes("LLM-suggested"))).toBe(false);
      await uiPage.evaluate(
        (response) => chrome.runtime.sendMessage({ type: "chaperone:resolve-approval", response }),
        { id: request.id, approved: false },
      );
      const outcome = await call;
      expect(outcome.ok).toBe(false);
      expect(await page.locator("#delete-status").textContent()).toBe("");
    } finally {
      await uiPage.evaluate((next) => chrome.runtime.sendMessage({ type: "chaperone:set-policy", policy: next }), originalPolicy);
      await bridge.stop();
    }
    await page.close();
  }, 20_000);

  test("content-script code cannot read the auth token", async () => {
    const { page, tabId } = await attachFixture("/index.html");
    await uiPage.evaluate((settings) => chrome.runtime.sendMessage({ type: "chaperone:settings", settings }), {
      serverUrl: "ws://127.0.0.1:47100",
      authToken: "super-secret-token-value-0123456789abcdefghij",
    });
    const reply = await worker.evaluate(
      (tab) =>
        chrome.scripting.executeScript({
          target: { tabId: tab },
          func: () =>
            chrome.runtime
              .sendMessage({ type: "chaperone:settings" })
              .then((value) => JSON.stringify(value))
              .catch((error) => `error: ${String(error)}`),
        }),
      tabId,
    );
    expect(JSON.stringify(reply)).not.toContain("super-secret-token-value");
    await page.close();
  });

  test("kill switch detaches every tab", async () => {
    await attachFixture("/index.html");
    const result = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:detach-all" }),
    )) as { ok: boolean; detached: number[] };
    expect(result.ok).toBe(true);
    expect(result.detached.length).toBeGreaterThan(0);
    const state = (await uiPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: "chaperone:get-state" }),
    )) as { state: { tabs: unknown[] } };
    expect(state.state.tabs.length).toBe(0);
  });
});
