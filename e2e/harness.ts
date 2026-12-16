import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const CACHED_CHROMIUM = join(
  process.env.HOME ?? "",
  ".cache/ms-playwright/chromium-1259/chrome-linux64/chrome",
);

export interface Launched {
  context: BrowserContext;
  extensionId: string;
  userDataDir: string;
  close: () => Promise<void>;
}

/**
 * Copies the built extension and, when grantOrigin is set, adds it to
 * host_permissions in the copy's manifest. Headless Chrome cannot show the
 * optional-host-permission prompt (it requires a user gesture), so the E2E run
 * starts from the state a user's confirmed prompt produces. The shipped
 * manifest keeps optional_host_permissions only.
 */
function prepareExtension(extensionPath: string, grantOrigin?: string): { path: string; cleanup: () => void } {
  if (!grantOrigin) return { path: extensionPath, cleanup: () => {} };
  const dir = mkdtempSync(join(tmpdir(), "chaperone-ext-"));
  cpSync(extensionPath, dir, { recursive: true });
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  // Chrome match patterns have no port component; a host pattern covers all ports.
  const url = new URL(grantOrigin);
  manifest.host_permissions = [`${url.protocol}//${url.hostname}/*`];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { path: dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export async function launchExtension(extensionPath: string, grantOrigin?: string): Promise<Launched> {
  const executablePath = process.env.CHROME_PATH ?? CACHED_CHROMIUM;
  const userDataDir = mkdtempSync(join(tmpdir(), "chaperone-e2e-"));
  const prepared = prepareExtension(extensionPath, grantOrigin);
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath,
    headless: false,
    args: [
      "--headless=new",
      `--disable-extensions-except=${prepared.path}`,
      `--load-extension=${prepared.path}`,
      "--no-first-run",
      "--no-default-browser-check",
    ],
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
  const extensionId = new URL(worker.url()).host;
  return {
    context,
    extensionId,
    userDataDir,
    close: async () => {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
      prepared.cleanup();
    },
  };
}

export async function openFixture(context: BrowserContext, path: string, baseUrl: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${baseUrl}${path}`);
  return page;
}

export async function extensionPage(context: BrowserContext, extensionId: string, path: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${path}`);
  return page;
}
