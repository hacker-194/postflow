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

interface StoredGroupsResponse {
  success: boolean;
  data?: ExtractedGroup[];
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXTENSION_PATH = path.resolve(__dirname, '../dist');
const POPUP_URL = (extensionId: string) => `chrome-extension://${extensionId}/src/popup/index.html`;
const MESSENGER_URL = 'https://www.messenger.com/';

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

/**
 * Group sync needs a real session. messenger.com is served to logged-out visitors at
 * the same URL, and isVisible() does not wait, so use the Facebook session cookie.
 */
async function skipUnlessLoggedIn(page: Page): Promise<void> {
  const cookies = await page.context().cookies('https://www.facebook.com');
  const loggedIn = cookies.some(cookie => cookie.name === 'c_user' && cookie.value !== '');
  test.skip(!loggedIn, 'Messenger is not logged in in this profile; group sync needs a session');
}

/** Opens messenger.com in a new tab the same way the popup's Sync button does. */
async function openMessenger(host: Page): Promise<Page> {
  await host.evaluate(url => {
    chrome.tabs.create({ url, active: true });
  }, MESSENGER_URL);
  const page = await persistentContext.waitForEvent('page', {
    predicate: p => p.url().includes('messenger.com'),
    timeout: 20000,
  });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });
  await skipUnlessLoggedIn(page);
  // Let the chat list render before the background extracts from it.
  await page.waitForTimeout(5000);
  return page;
}

async function syncMessenger(host: Page): Promise<SyncGroupsResponse> {
  return host.evaluate(
    () =>
      new Promise<SyncGroupsResponse>(resolve => {
        chrome.runtime.sendMessage({ type: 'SYNC_MESSENGER_GROUPS' }, response =>
          resolve(response as SyncGroupsResponse)
        );
      })
  );
}

async function storedMessengerGroups(host: Page): Promise<ExtractedGroup[]> {
  const response = await host.evaluate(
    () =>
      new Promise<StoredGroupsResponse>(resolve => {
        chrome.runtime.sendMessage({ type: 'GET_MESSENGER_GROUPS' }, result =>
          resolve(result as StoredGroupsResponse)
        );
      })
  );
  return response.data ?? [];
}

test.describe('Messenger Group Sync', () => {
  test('opens messenger.com from popup and triggers SYNC_MESSENGER_GROUPS', async () => {
    const popupPage = await openPopup();
    let messengerPage: Page | undefined;

    try {
      await expect(popupPage.getByRole('button', { name: /Sync Messenger/i })).toBeVisible();
      messengerPage = await openMessenger(popupPage);

      const result = await syncMessenger(popupPage);
      expect(result.success, `sync failed: ${result.error ?? 'unknown error'}`).toBe(true);
      expect(result.groups?.length).toBeGreaterThan(0);
    } finally {
      await messengerPage?.close();
      await popupPage.close();
    }
  });

  test('verifies groups extracted and stored after sync', async () => {
    const popupPage = await openPopup();
    let messengerPage: Page | undefined;

    try {
      messengerPage = await openMessenger(popupPage);
      const result = await syncMessenger(popupPage);

      expect(result.success, `sync failed: ${result.error ?? 'unknown error'}`).toBe(true);
      expect(Array.isArray(result.groups)).toBe(true);
      for (const group of result.groups ?? []) {
        expect(group.id.length).toBeGreaterThan(0);
        expect(group.name.length).toBeGreaterThan(0);
      }
    } finally {
      await messengerPage?.close();
      await popupPage.close();
    }
  });

  test('stores synced groups in IndexedDB', async () => {
    const popupPage = await openPopup();
    let messengerPage: Page | undefined;

    try {
      messengerPage = await openMessenger(popupPage);
      const result = await syncMessenger(popupPage);
      expect(result.success, `sync failed: ${result.error ?? 'unknown error'}`).toBe(true);

      // Read through the extension origin: a web page cannot see the extension's IndexedDB.
      const stored = await storedMessengerGroups(popupPage);
      expect(stored.length).toBeGreaterThan(0);
      expect(stored.length).toBeGreaterThanOrEqual(result.groups?.length ?? 0);
    } finally {
      await messengerPage?.close();
      await popupPage.close();
    }
  });
});
