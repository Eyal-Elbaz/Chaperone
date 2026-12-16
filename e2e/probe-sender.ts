import { launchExtension, extensionPage } from "./harness";
const launched = await launchExtension(process.cwd() + "/packages/extension/dist");
const ui = await extensionPage(launched.context, launched.extensionId, "sidepanel.html");
const reply = await ui.evaluate(async () => {
  const r = await chrome.runtime.sendMessage({ type: "chaperone:get-state" });
  return { ok: (r as any).ok };
});
console.log("get-state from sidepanel:", JSON.stringify(reply));
const attached = await ui.evaluate(async () => chrome.runtime.sendMessage({ type: "chaperone:attach-active", tabId: 1 }));
console.log("attach reply:", JSON.stringify(attached));
await launched.close();
