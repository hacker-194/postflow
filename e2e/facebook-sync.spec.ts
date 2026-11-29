import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';

interface ExtractedGroup {
  id: string;
  name: string;
}

interface SyncGroupsResponse {
  success: boolean;
  groups?: ExtractedGroup[];
  error?: string;
}

interface AllGroupsResponse {
  success: boolean;
  data?: Array<ExtractedGroup & { platform?: string }>;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXTENSION_PATH = path.resolve(__dirname, '../dist');
const POPUP_URL = (extensionId: string) => `chrome-extension://${extensionId}/src/popup/index.html`;
const OPTIONS_URL = (extensionId: string) =>
  `chrome-extension://${extensionId}/src/options/index.html`;

let extensionId: string;
let persistentContext: BrowserContext;

test.describe.configure({ retries: 0, timeout: 120000 });

test.beforeAll(async () => {
  if (!existsSync(path.join(EXTENSION_PATH, 'manifest.json'))) {
    throw new Error(
      `Built extension not found at ${EXTENSION_PATH}. Run "npm run build" before the E2E tests.`
    );
  }

  persistentContext = await chromium.launchPersistentContext(process.env.FGP_E2E_PROFILE ?? '', {
    channel: 'chromium',
    headless: false,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });

  const serviceWorker =
    persistentContext
      .serviceWorkers()
      .find(worker => worker.url().startsWith('chrome-extension://')) ??
    (await persistentContext.waitForEvent('serviceworker', {
      predicate: worker => worker.url().startsWith('chrome-extension://'),
      timeout: 15000,
    }));

  extensionId = new URL(serviceWorker.url()).hostname;
  if (!extensionId) {
    throw new Error(
      `Could not extract extension ID from service worker URL: ${serviceWorker.url()}`
    );
  }
});

test.afterAll(async () => {
  await persistentContext?.close();
});

async function openPopup(): Promise<Page> {
  const page = await persistentContext.newPage();
  await page.goto(POPUP_URL(extensionId));
  await expect(page.locator('.fgp-popup')).toBeVisible();
  return page;
}

async function openOptions(): Promise<Page> {
  const page = await persistentContext.newPage();
  await page.goto(OPTIONS_URL(extensionId));
  await expect(page.locator('.fgp-options')).toBeVisible();
  return page;
}

/**
 * Group sync needs a real session. Facebook keeps /groups/feed/ in the URL while
 * showing the login card, and isVisible() does not wait, so the session cookie is
 * the only race-free signal.
 */
async function skipUnlessLoggedIn(page: Page): Promise<void> {
  const cookies = await page.context().cookies('https://www.facebook.com');
  const loggedIn = cookies.some(cookie => cookie.name === 'c_user' && cookie.value !== '');
  test.skip(!loggedIn, 'Facebook is not logged in in this profile; group sync needs a session');
}

/** Opens the real groups feed in a new tab, the same way the Options button does. */
async function openGroupsFeed(host: Page): Promise<Page> {
  await host.evaluate(() => {
    chrome.tabs.create({ url: 'https://www.facebook.com/groups/feed/', active: true });
  });
  const feed = await persistentContext.waitForEvent('page', {
    predicate: page => page.url().includes('facebook.com'),
    timeout: 20000,
  });
  await feed.waitForLoadState('domcontentloaded', { timeout: 30000 });
  await skipUnlessLoggedIn(feed);
  return feed;
}

/** SYNC_GROUPS runs in the background against every facebook.com tab. */
async function syncGroups(host: Page): Promise<SyncGroupsResponse> {
  return host.evaluate(
    () =>
      new Promise<SyncGroupsResponse>(resolve => {
        chrome.runtime.sendMessage({ type: 'SYNC_GROUPS' }, response =>
          resolve(response as SyncGroupsResponse)
        );
      })
  );
}

async function storedGroups(host: Page): Promise<Array<ExtractedGroup & { platform?: string }>> {
  const response = await host.evaluate(
    () =>
      new Promise<AllGroupsResponse>(resolve => {
        chrome.runtime.sendMessage({ type: 'GET_ALL_GROUPS' }, result =>
          resolve(result as AllGroupsResponse)
        );
      })
  );
  return response.data ?? [];
}

test.describe('Facebook Groups Feed Sync', () => {
  test('opens Facebook groups feed from options and triggers sync', async () => {
    const optionsPage = await openOptions();
    let feed: Page | undefined;

    try {
      // The real Options navigation, as a user sees it.
      await optionsPage.getByRole('tab', { name: /Groups & Lists/i }).click();
      await expect(optionsPage.getByRole('heading', { name: 'Groups & Lists' })).toBeVisible();
      await expect(optionsPage.getByRole('button', { name: /Sync Facebook/i })).toBeVisible();

      feed = await openGroupsFeed(optionsPage);
      await expect(feed).toHaveURL(/facebook\.com\/groups\/feed/);

      const result = await syncGroups(optionsPage);
      expect(result.success, `sync failed: ${result.error ?? 'unknown error'}`).toBe(true);
      expect(result.groups?.length).toBeGreaterThan(0);

      for (const group of result.groups ?? []) {
        expect(group.id.length).toBeGreaterThan(0);
        expect(group.name.length).toBeGreaterThan(0);
      }
    } finally {
      await feed?.close();
      await optionsPage.close();
    }
  });

  test('verifies groups extracted and stored in IndexedDB', async () => {
    const optionsPage = await openOptions();
    let feed: Page | undefined;
    let popupPage: Page | undefined;

    try {
      await optionsPage.getByRole('tab', { name: /Groups & Lists/i }).click();
      await expect(optionsPage.getByRole('heading', { name: 'Groups & Lists' })).toBeVisible();

      feed = await openGroupsFeed(optionsPage);
      const result = await syncGroups(optionsPage);
      expect(result.success, `sync failed: ${result.error ?? 'unknown error'}`).toBe(true);

      const stored = (await storedGroups(optionsPage)).filter(
        group => group.platform === 'facebook'
      );
      expect(stored.length).toBeGreaterThan(0);
      expect(stored.length).toBeGreaterThanOrEqual(result.groups?.length ?? 0);

      // The popup reads the same IndexedDB, so it must show the synced groups too.
      popupPage = await openPopup();
      await popupPage.getByRole('tab', { name: 'Lists' }).click();
      await expect(popupPage.getByRole('heading', { name: 'Group Lists' })).toBeVisible();
    } finally {
      await popupPage?.close();
      await feed?.close();
      await optionsPage.close();
    }
  });
});
