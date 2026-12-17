import type { AttachedTabInfo } from "@chaperone/shared";
import { chromeApi } from "./chrome-api";

const STORAGE_KEY = "chaperone:attached-tabs";

export type AttachedTab = AttachedTabInfo;

// Attachments are durable user intent, so they live in local storage and
// survive both service-worker and browser restarts.
export async function loadAttachedTabs(): Promise<AttachedTab[]> {
  const stored = await chromeApi().storage.local.get(STORAGE_KEY);
  return (stored[STORAGE_KEY] as AttachedTab[] | undefined) ?? [];
}

export async function saveAttachedTabs(tabs: AttachedTab[]): Promise<void> {
  await chromeApi().storage.local.set({ [STORAGE_KEY]: tabs });
}

export function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

export function toAttachedTab(tab: chrome.tabs.Tab): AttachedTab | undefined {
  const origin = originOf(tab.url);
  if (origin === undefined || tab.id === undefined || tab.windowId === undefined) return undefined;
  return {
    tabId: tab.id,
    windowId: tab.windowId,
    url: tab.url ?? "",
    title: tab.title ?? "(untitled)",
    origin,
    attachedAt: Date.now(),
  };
}

export function patternForOrigin(origin: string): string {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

export async function ensureOriginPermission(origin: string): Promise<boolean> {
  if (originOf(origin) === undefined) return false;
  const pattern = patternForOrigin(origin);
  const granted = await chromeApi().permissions.contains({ origins: [pattern] });
  if (granted) return true;
  return chromeApi().permissions.request({ origins: [pattern] });
}
