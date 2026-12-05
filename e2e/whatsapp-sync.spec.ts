import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';

interface SyncGroupsResponse {
  success: boolean;
  groups?: Array<{ id: string; name: string; [key: string]: unknown }>;
  error?: string;
}

interface GetGroupsResponse {
  success: boolean;
  data?: Array<{ id: string; name: string; [key: string]: unknown }>;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXTENSION_PATH = path.resolve(__dirname, '../dist');
const POPUP_URL = (extensionId: string) => `chrome-extension://${extensionId}/src/popup/index.html`;
const OPTIONS_URL = (extensionId: string) =>
  `chrome-extension://${extensionId}/src/options/index.html`;

let extensionId: string;
let persistentContext: BrowserContext;

test.describe.configure({ retries: 0, timeout: 180000 });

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
 * Returns the WhatsApp Web tab, waiting for the popup/options button to open it.
 * The previous code found a fallback page and then still used the (undefined)
 * first lookup, which crashed before any assertion ran.
 */
async function waitForWhatsAppTab(timeout = 20000): Promise<Page> {
  const existing = persistentContext.pages().find(page => page.url().includes('web.whatsapp.com'));
  if (existing) return existing;
  const opened = await persistentContext.waitForEvent('page', {
    predicate: page => page.url().includes('web.whatsapp.com'),
    timeout,
  });
  await opened.waitForLoadState('domcontentloaded', { timeout: 60000 });
  return opened;
}

/**
 * WhatsApp Web shows a QR screen until the user scans it. Sync can only be
 * verified with a real session, so tests skip instead of hanging for two minutes.
 */
async function whatsAppLoginState(page: Page): Promise<'qr' | 'chats'> {
  const qrCode = page.locator(
    '[data-testid="qr-code"], canvas[aria-label*="QR"], .landing-wrapper'
  );
  const chatList = page.locator('[data-testid="chat-list"], #pane-side, [role="listitem"]');

  await Promise.race([
    qrCode
      .first()
      .waitFor({ state: 'visible', timeout: 30000 })
      .catch(() => {}),
    chatList
      .first()
      .waitFor({ state: 'visible', timeout: 30000 })
      .catch(() => {}),
  ]);

  const qrVisible = await qrCode
    .first()
    .isVisible({ timeout: 2000 })
    .catch(() => false);
  return qrVisible ? 'qr' : 'chats';
}

test.describe('WhatsApp Web Group Sync Flow', () => {
  test('opens WhatsApp Web from popup and triggers SYNC_WHATSAPP_GROUPS', async () => {
    // Step 1: Open popup
    const popup = await openPopup();

    // Step 2: Click "Sync WhatsApp" button to open WhatsApp Web
    await popup.getByRole('button', { name: /Sync WhatsApp/i }).click();

    // Step 3: Wait for WhatsApp Web tab to open
    const waPage = await waitForWhatsAppTab();

    try {
      // Step 4: Wait for WhatsApp Web to load (QR code or chat list)
      await waPage.waitForLoadState('domcontentloaded', { timeout: 60000 });
      const loginState = await whatsAppLoginState(waPage);
      test.skip(
        loginState === 'qr',
        'WhatsApp Web is not logged in (QR screen shown); group sync needs a real session'
      );

      // Step 5: Wait for content script to load and be ready
      // The content script injects a share button when forward buttons are found
      await waPage.waitForTimeout(3000);

      // Step 6: Trigger SYNC_WHATSAPP_GROUPS from background via popup
      // We can send message directly to background or use the popup's sync mechanism
      const result = await popup.evaluate(async (_extId: string) => {
        return new Promise<SyncGroupsResponse>(resolve => {
          chrome.runtime.sendMessage(
            { type: 'SYNC_WHATSAPP_GROUPS' },
            (response: SyncGroupsResponse) => resolve(response)
          );
        });
      }, extensionId);

      console.log('SYNC_WHATSAPP_GROUPS result:', result);

      // Step 7: Verify sync succeeded and groups were extracted
      expect(result).toBeDefined();
      expect(result.success).toBe(true);
      expect(result.groups).toBeDefined();
      expect(Array.isArray(result.groups)).toBe(true);
      expect(result.groups.length).toBeGreaterThan(0);

      // Step 8: Verify groups have expected structure
      for (const group of result.groups) {
        expect(group).toHaveProperty('id');
        expect(group).toHaveProperty('name');
        expect(typeof group.id).toBe('string');
        expect(typeof group.name).toBe('string');
        expect(group.id.length).toBeGreaterThan(0);
        expect(group.name.length).toBeGreaterThan(0);
      }

      // Step 9: Verify groups are stored in extension storage
      // Check by requesting stored groups
      const storedGroups = await popup.evaluate(async () => {
        return new Promise<GetGroupsResponse>(resolve => {
          chrome.runtime.sendMessage(
            { type: 'GET_WHATSAPP_GROUPS' },
            (response: GetGroupsResponse) => resolve(response)
          );
        });
      });

      expect(storedGroups).toBeDefined();
      expect(storedGroups.success).toBe(true);
      expect(Array.isArray(storedGroups.data)).toBe(true);
      expect(storedGroups.data.length).toBeGreaterThan(0);

      // Verify stored groups match synced groups
      const syncedNames = result.groups?.map(g => g.name).sort() ?? [];
      const storedNames = storedGroups.data?.map(g => g.name).sort() ?? [];
      expect(storedNames).toEqual(syncedNames);
    } finally {
      await waPage.close();
      await popup.close();
    }
  });

  test('opens WhatsApp Web from options and triggers SYNC_WHATSAPP_GROUPS', async () => {
    // Step 1: Open options page
    const options = await openOptions();

    // Step 2: Find and click WhatsApp sync button
    await options.getByRole('button', { name: /Sync.*WhatsApp/i }).click();

    // Step 3: Wait for WhatsApp Web tab to open
    const waPage = await waitForWhatsAppTab();

    try {
      // Step 4: Wait for WhatsApp Web to load
      await waPage.waitForLoadState('domcontentloaded', { timeout: 60000 });
      const loginState = await whatsAppLoginState(waPage);
      test.skip(
        loginState === 'qr',
        'WhatsApp Web is not logged in (QR screen shown); group sync needs a real session'
      );

      await waPage.waitForTimeout(3000);

      // Step 5: Trigger SYNC_WHATSAPP_GROUPS from options
      const result = await options.evaluate(async () => {
        return new Promise<SyncGroupsResponse>(resolve => {
          chrome.runtime.sendMessage(
            { type: 'SYNC_WHATSAPP_GROUPS' },
            (response: SyncGroupsResponse) => resolve(response)
          );
        });
      });

      console.log('SYNC_WHATSAPP_GROUPS result from options:', result);

      // Step 6: Verify sync succeeded
      expect(result).toBeDefined();
      expect(result.success).toBe(true);
      expect(result.groups).toBeDefined();
      expect(Array.isArray(result.groups)).toBe(true);
      expect(result.groups.length).toBeGreaterThan(0);

      // Step 7: Verify groups are stored
      const storedGroups = await options.evaluate(async () => {
        return new Promise<GetGroupsResponse>(resolve => {
          chrome.runtime.sendMessage(
            { type: 'GET_WHATSAPP_GROUPS' },
            (response: GetGroupsResponse) => resolve(response)
          );
        });
      });

      expect(storedGroups).toBeDefined();
      expect(storedGroups.success).toBe(true);
      expect(Array.isArray(storedGroups.data)).toBe(true);
      expect(storedGroups.data.length).toBeGreaterThan(0);
    } finally {
      await waPage.close();
      await options.close();
    }
  });

  test('verifies WhatsApp content script loads on web.whatsapp.com', async () => {
    // The content script runs as soon as the page loads, even on the QR screen, so
    // the console listener has to be attached before navigation.
    const consoleLogs: string[] = [];
    const waPage = await persistentContext.newPage();
    waPage.on('console', msg => {
      if (msg.text().includes('content-whatsapp') || msg.text().includes('FGP')) {
        consoleLogs.push(msg.text());
      }
    });

    try {
      await waPage.goto('https://web.whatsapp.com', {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });
      // Login state does not matter here: verify the script itself, not group sync.
      await whatsAppLoginState(waPage);
      await waPage.waitForTimeout(5000);

      const shareButton = waPage.locator('[data-testid="fgp-share-to-groups-whatsapp"]');

      // Verify content script is loaded by checking for console logs
      const hasWhatsAppLogs = consoleLogs.some(log => log.includes('content-whatsapp'));
      expect(hasWhatsAppLogs).toBe(true);

      // If forward buttons exist, share button should be injected
      const forwardButtons = await waPage
        .locator('[data-testid="forward"], [data-testid="msg-forward"], [aria-label*="Forward" i]')
        .count();
      if (forwardButtons > 0) {
        await expect(shareButton).toBeVisible({ timeout: 5000 });
      }
    } finally {
      await waPage.close();
    }
  });
});

test.describe('WhatsApp Sync Edge Cases', () => {
  test('handles SYNC_WHATSAPP_GROUPS when no WhatsApp Web tab is open', async () => {
    const popup = await openPopup();

    try {
      // Close any existing WhatsApp Web tabs
      const pages = persistentContext.pages();
      for (const page of pages) {
        if (page.url().includes('web.whatsapp.com')) {
          await page.close();
        }
      }

      // Try to sync without WhatsApp Web tab open
      const result = await popup.evaluate(async () => {
        return new Promise<SyncGroupsResponse>(resolve => {
          chrome.runtime.sendMessage(
            { type: 'SYNC_WHATSAPP_GROUPS' },
            (response: SyncGroupsResponse) => resolve(response)
          );
        });
      });

      // Should fail with appropriate error
      expect(result).toBeDefined();
      expect(result.success).toBe(false);
      expect(result.error).toContain('No WhatsApp Web tab open');
    } finally {
      await popup.close();
    }
  });

  test('verifies groups persist after sync', async () => {
    const popup = await openPopup();

    try {
      // Get initial groups (might be empty or from previous test)
      const initialGroups = await popup.evaluate(async () => {
        return new Promise<GetGroupsResponse>(resolve => {
          chrome.runtime.sendMessage(
            { type: 'GET_WHATSAPP_GROUPS' },
            (response: GetGroupsResponse) => resolve(response)
          );
        });
      });

      expect(initialGroups.success).toBe(true);

      // Open WhatsApp Web and sync
      await popup.getByRole('button', { name: /Sync WhatsApp/i }).click();

      const waPage = await waitForWhatsAppTab();

      try {
        await waPage.waitForLoadState('domcontentloaded', { timeout: 60000 });
        const loginState = await whatsAppLoginState(waPage);
        test.skip(
          loginState === 'qr',
          'WhatsApp Web is not logged in (QR screen shown); group sync needs a real session'
        );

        await waPage.waitForTimeout(3000);

        // Trigger sync
        const syncResult = await popup.evaluate(async () => {
          return new Promise<SyncGroupsResponse>(resolve => {
            chrome.runtime.sendMessage(
              { type: 'SYNC_WHATSAPP_GROUPS' },
              (response: SyncGroupsResponse) => resolve(response)
            );
          });
        });

        expect(syncResult.success).toBe(true);
        expect(syncResult.groups?.length).toBeGreaterThan(0);

        // Verify groups persisted
        const finalGroups = await popup.evaluate(async () => {
          return new Promise<GetGroupsResponse>(resolve => {
            chrome.runtime.sendMessage(
              { type: 'GET_WHATSAPP_GROUPS' },
              (response: GetGroupsResponse) => resolve(response)
            );
          });
        });

        expect(finalGroups.success).toBe(true);
        expect(finalGroups.data.length).toBeGreaterThanOrEqual(syncResult.groups.length);

        // Verify group structure - only check newly synced groups (old stored data may lack platform field)
        const syncedIds = new Set(syncResult.groups?.map(g => g.id) ?? []);
        for (const group of finalGroups.data) {
          expect(group).toHaveProperty('id');
          expect(group).toHaveProperty('name');
          if (syncedIds.has(group.id)) {
            expect(group.platform).toBe('whatsapp');
          }
        }
      } finally {
        await waPage.close();
      }
    } finally {
      await popup.close();
    }
  });
});
