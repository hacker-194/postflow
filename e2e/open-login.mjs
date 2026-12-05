/**
 * Opens Chromium with the built extension in a persistent profile so you can log in
 * to WhatsApp Web and Facebook once. Close the window when done; the profile keeps
 * the session for `FGP_E2E_PROFILE=... npx playwright test`.
 */
import { chromium } from '@playwright/test';
import path from 'node:path';

const extensionPath = path.resolve('dist');
const profilePath = path.resolve(process.env.FGP_E2E_PROFILE ?? '.e2e-profile');

const context = await chromium.launchPersistentContext(profilePath, {
  channel: 'chromium',
  headless: false,
  viewport: null,
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--start-maximized',
  ],
});

const pages = context.pages();
const whatsapp = pages[0] ?? (await context.newPage());
await whatsapp.goto('https://web.whatsapp.com', { waitUntil: 'domcontentloaded' });

const facebook = await context.newPage();
await facebook.goto('https://www.facebook.com/groups/feed/', { waitUntil: 'domcontentloaded' });

console.log(`Profile: ${profilePath}`);
console.log('Log in to WhatsApp (scan the QR) and Facebook in this window, then close it.');
console.log(`Then run: FGP_E2E_PROFILE=${profilePath} npx playwright test`);

await new Promise(resolve => context.on('close', resolve));
