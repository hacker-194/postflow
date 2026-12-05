import { chromium, expect, test } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXTENSION_PATH = path.resolve(__dirname, '../dist');

test('opens the Facebook share sheet without publishing', async () => {
  const profilePath = process.env.FGP_E2E_PROFILE;
  if (!profilePath) {
    test.skip(true, 'Set FGP_E2E_PROFILE after running npm run e2e:login');
    return;
  }
  test.setTimeout(180000);
  if (!existsSync(path.join(EXTENSION_PATH, 'manifest.json'))) {
    throw new Error(
      `Built extension not found at ${EXTENSION_PATH}. Run "npm run build" before the E2E tests.`
    );
  }

  const persistentContext = await chromium.launchPersistentContext(path.resolve(profilePath), {
    channel: 'chromium',
    headless: false,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });

  try {
    const serviceWorker =
      persistentContext
        .serviceWorkers()
        .find(worker => worker.url().startsWith('chrome-extension://')) ??
      (await persistentContext.waitForEvent('serviceworker', {
        predicate: worker => worker.url().startsWith('chrome-extension://'),
        timeout: 15000,
      }));
    expect(new URL(serviceWorker.url()).hostname).not.toBe('');

    const facebookPage = await persistentContext.newPage();
    await facebookPage.goto('https://www.facebook.com/groups/feed/', {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });

    const facebookLoggedIn = (await persistentContext.cookies('https://www.facebook.com')).some(
      cookie => cookie.name === 'c_user' && cookie.value !== ''
    );
    test.skip(!facebookLoggedIn, 'Sign in to Facebook using npm run e2e:login first');

    const injectedButton = facebookPage.getByTestId('fgp-share-to-groups').first();
    await expect(injectedButton).toBeVisible({ timeout: 60000 });
    await injectedButton.dispatchEvent('click');

    const shareSheet = facebookPage.locator('.fgp-sheet');
    await expect(shareSheet).toBeVisible({ timeout: 15000 });
    await expect(shareSheet.getByRole('heading', { name: 'Share to Groups' })).toBeVisible();
    await expect(shareSheet.getByRole('button', { name: /share now/i })).toBeDisabled();
  } finally {
    await persistentContext.close();
  }
});
