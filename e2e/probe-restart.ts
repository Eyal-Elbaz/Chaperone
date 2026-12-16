import { join } from "node:path";
import { launchExtension, openFixture, extensionPage } from "./harness";
const server = Bun.serve({
  hostname: "127.0.0.1", port: 4173,
  fetch(req) {
    const url = new URL(req.url);
    const file = Bun.file(join(process.cwd(), "fixtures/site", url.pathname === "/" ? "/index.html" : url.pathname));
    return file.exists().then((ok) => (ok ? new Response(file) : new Response("nf", { status: 404 })));
  },
});
const launched = await launchExtension(process.cwd() + "/packages/extension/dist", "http://127.0.0.1:4173");
let worker = launched.context.serviceWorkers()[0]!;
const ui = await extensionPage(launched.context, launched.extensionId, "sidepanel.html");
await openFixture(launched.context, "/index.html", "http://127.0.0.1:4173");
const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: "http://127.0.0.1:4173/*" }))[0]?.id);
await ui.evaluate(async (id) => chrome.runtime.sendMessage({ type: "chaperone:attach-active", tabId: id }), tabId);
await ui.evaluate(() => chrome.runtime.sendMessage({ type: "chaperone:get-state" }));
const before = await ui.evaluate(async () => {
  const s = await chrome.runtime.sendMessage({ type: "chaperone:get-state" });
  return { tabs: s.state.tabs.length, taint: s.state.taint };
});
console.log("before:", JSON.stringify(before));
// Force the service worker to stop and restart.
const cdp = await launched.context.newCDPSession(ui);
await cdp.send("ServiceWorker.enable");
await cdp.send("ServiceWorker.stopAllWorkers");
await new Promise((r) => setTimeout(r, 1000));
worker = await launched.context.waitForEvent("serviceworker", { timeout: 10000 });
await new Promise((r) => setTimeout(r, 500));
const after = await ui.evaluate(async () => {
  const s = await chrome.runtime.sendMessage({ type: "chaperone:get-state" });
  return { tabs: s.state.tabs.length, taint: s.state.taint };
});
console.log("after: ", JSON.stringify(after));
await launched.close();
server.stop(true);
