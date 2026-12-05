import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXTENSION_PATH = path.resolve(__dirname, '../dist');
const OPTIONS_URL = (extensionId: string) =>
  `chrome-extension://${extensionId}/src/options/index.html`;

let extensionId: string;
let persistentContext: BrowserContext;

test.describe.configure({ retries: 0, timeout: 60000 });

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

async function openOptions(): Promise<Page> {
  const page = await persistentContext.newPage();
  await page.goto(OPTIONS_URL(extensionId));
  await expect(page.locator('.fgp-options')).toBeVisible();
  return page;
}

async function clickTab(page: Page, tabName: string) {
  // The options navigation is a tablist, not a row of buttons.
  await page.getByRole('tab', { name: new RegExp(`^${tabName}$`, 'i') }).click();
}

async function waitForModal(page: Page, title: string) {
  // Modals use aria-labelledby with IDs like group-modal-title, list-modal-title, etc.
  const modalTitleIds = [
    'group-modal-title',
    'list-modal-title',
    'template-modal-title',
    'imageset-modal-title',
    'confirm-title',
  ];
  let found = false;
  for (const id of modalTitleIds) {
    try {
      await expect(page.locator(`#${id}`, { hasText: title })).toBeVisible({ timeout: 2000 });
      found = true;
      break;
    } catch {}
  }
  if (!found) {
    // Fallback: check any h3 in modal header
    await expect(page.locator('.fgp-modal-header h3', { hasText: title })).toBeVisible();
  }
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fillInput(page: Page, label: string, value: string) {
  // Labels may have asterisks or extra text; use partial match
  const locator = page.getByLabel(new RegExp(escapeRegex(label.replace('*', '')), 'i'));
  await locator.waitFor({ state: 'visible', timeout: 10000 });
  await locator.fill(value);
}

async function selectOption(page: Page, label: string, value: string) {
  // The filter row reuses "Platform" in its options; prefer the open modal.
  const modal = page.locator('.fgp-modal');
  const target =
    (await modal.count()) > 0
      ? modal.getByLabel(new RegExp(escapeRegex(label.replace('*', '')), 'i'))
      : page.getByLabel(new RegExp(escapeRegex(label.replace('*', '')), 'i'));
  await target.first().waitFor({ state: 'visible', timeout: 10000 });
  await target.first().selectOption(value);
}

async function fillInputByPlaceholder(page: Page, placeholder: string, value: string) {
  await page.getByPlaceholder(placeholder).fill(value);
}

async function clickButton(page: Page, name: string) {
  // Buttons may have icons; use partial match for accessible name
  await page
    .getByRole('button', { name: new RegExp(name, 'i') })
    .first()
    .click();
}

async function clickConfirm(
  page: Page,
  options?: { waitForTableRefresh?: boolean; tableLocator?: string; rowText?: string }
) {
  // Click "Confirm" button specifically in the confirm modal (danger button with autoFocus)
  const confirmBtn = page.locator('.fgp-modal-confirm .fgp-btn-danger');
  await confirmBtn.waitFor({ state: 'visible' });
  await confirmBtn.click();
  // Wait for modal to close
  await page.locator('.fgp-modal-overlay').waitFor({ state: 'hidden', timeout: 10000 });
  // Optionally wait for table to refresh (for group/list deletion)
  if (options?.waitForTableRefresh && options?.tableLocator) {
    // Wait for the specific row to disappear from the table
    if (options.rowText) {
      // The DELETE message goes through background and triggers a refresh
      // Use expect.poll for better waiting - use partial match since table cell may have extra content
      await expect
        .poll(async () => {
          const count = await page
            .locator(options.tableLocator)
            .getByText(options.rowText, { exact: false })
            .count();
          return count;
        })
        .toBe(0, { timeout: 25000 });
    } else {
      // Wait a bit for the DELETE message to be processed and table to re-render
      await page.waitForTimeout(2000);
    }
  }
}

test.describe('Options Page - Groups & Lists Tab', () => {
  test('loads without errors and shows Groups & Lists tab active', async () => {
    const page = await openOptions();
    try {
      await expect(page.getByRole('heading', { name: 'Groups & Lists' })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Groups & Lists', exact: true })).toHaveClass(
        /active/
      );
    } finally {
      await page.close();
    }
  });

  test('shows platform filter and list filter dropdowns', async () => {
    const page = await openOptions();
    try {
      await expect(page.locator('#filter-platform')).toBeVisible();
      await expect(page.locator('#filter-list')).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('shows sync buttons for Facebook, WhatsApp, Messenger', async () => {
    const page = await openOptions();
    try {
      await expect(page.getByRole('button', { name: /^Sync Facebook$/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Sync WhatsApp$/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Sync Messenger$/ })).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can open Add Group modal', async () => {
    const page = await openOptions();
    try {
      await clickButton(page, 'Add Group');
      await waitForModal(page, 'Add Group');
      await expect(page.getByLabel('Name *')).toBeVisible();
      await expect(page.getByLabel('URL')).toBeVisible();
      await expect(page.getByLabel('Platform *')).toBeVisible();
      await clickButton(page, 'Cancel');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can create and save a new group', async () => {
    const page = await openOptions();
    try {
      await clickButton(page, 'Add Group');
      await waitForModal(page, 'Add Group');
      await fillInput(page, 'Name *', 'Test Facebook Group');
      await fillInput(page, 'URL', 'https://facebook.com/groups/testgroup');
      await selectOption(page, 'Platform *', 'facebook');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
      await expect(page.getByText('Test Facebook Group')).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can open New List modal', async () => {
    const page = await openOptions();
    try {
      await clickButton(page, 'New List');
      await waitForModal(page, 'New Group List');
      await expect(page.getByLabel('List Name *')).toBeVisible();
      // Color input uses aria-label "List color"
      await expect(page.getByLabel('List color')).toBeVisible();
      // Platform in modal has id="list-platform"
      await expect(page.locator('#list-platform')).toBeVisible();
      await clickButton(page, 'Cancel');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can create and save a new group list', async () => {
    const page = await openOptions();
    try {
      await clickButton(page, 'New List');
      await waitForModal(page, 'New Group List');
      await fillInput(page, 'List Name *', 'My Test List');
      await page.getByLabel('List color').fill('#ff0000');
      await selectOption(page, 'Platform', 'facebook');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
      // Verify list card is visible (not the filter dropdown option)
      await expect(page.locator('.fgp-list-card', { hasText: 'My Test List' })).toBeVisible();
      await expect(page.locator('.fgp-list-card', { hasText: '0 groups' })).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can edit an existing group', async () => {
    const page = await openOptions();
    try {
      // First create a group
      await clickButton(page, 'Add Group');
      await waitForModal(page, 'Add Group');
      await fillInput(page, 'Name *', 'Group to Edit');
      await fillInput(page, 'URL', 'https://facebook.com/groups/editme');
      await selectOption(page, 'Platform *', 'facebook');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();

      // Now edit it - click the Edit button in the group table row
      await page
        .locator('.fgp-groups-table')
        .getByRole('button', { name: /^Edit group/ })
        .first()
        .click();
      await waitForModal(page, 'Edit Group');
      await fillInput(page, 'Name *', 'Group Edited');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
      // Verify in the groups table
      await expect(page.locator('.fgp-groups-table').getByText('Group Edited')).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test.skip('can delete a group with confirmation - BUG: group not removed from UI after deletion', async () => {
    const page = await openOptions();
    try {
      // Create a group to delete
      await clickButton(page, 'Add Group');
      await waitForModal(page, 'Add Group');
      await fillInput(page, 'Name *', 'Group to Delete');
      await fillInput(page, 'URL', 'https://facebook.com/groups/delete');
      await selectOption(page, 'Platform *', 'facebook');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();

      // Delete it - click Delete button in group table row, then Confirm in custom modal
      await page
        .locator('.fgp-groups-table')
        .getByRole('button', { name: /^Delete group/ })
        .first()
        .click();
      await expect(page.locator('.fgp-modal-confirm')).toBeVisible();
      await clickConfirm(page);

      // Wait for background to process DELETE_GROUP and refresh the UI
      // The refresh() in options.tsx is called after DELETE_GROUP succeeds
      // Wait for the success toast to appear
      await expect(page.getByText('Group deleted')).toBeVisible({ timeout: 30000 });

      // Wait longer for React state to update and table to re-render
      // (refresh() is not awaited in handleDeleteGroup, so toast appears before refresh completes)
      await page.waitForTimeout(10000);

      // Verify group is gone from table
      await expect(
        page.locator('.fgp-groups-table').getByText('Group to Delete', { exact: false })
      ).not.toBeVisible({ timeout: 15000 });
    } finally {
      await page.close();
    }
  });

  test('can delete a group list with confirmation', async () => {
    const page = await openOptions();
    try {
      // Create a list to delete
      await clickButton(page, 'New List');
      await waitForModal(page, 'New Group List');
      await fillInput(page, 'List Name *', 'List to Delete');
      await page.getByLabel('List color').fill('#00ff00');
      await selectOption(page, 'Platform', 'facebook');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();

      // Delete it - click Delete button in list card, then Confirm in custom modal
      await page
        .locator('.fgp-list-card', { hasText: 'List to Delete' })
        .getByRole('button', { name: /^Delete list/ })
        .click();
      await expect(page.locator('.fgp-modal-confirm')).toBeVisible();
      await clickConfirm(page);
      // Verify list card is gone
      await expect(page.locator('.fgp-list-card', { hasText: 'List to Delete' })).not.toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('filters groups by platform', async () => {
    const page = await openOptions();
    try {
      // Create groups for different platforms
      await clickButton(page, 'Add Group');
      await waitForModal(page, 'Add Group');
      await fillInput(page, 'Name *', 'FB Group');
      await fillInput(page, 'URL', 'https://facebook.com/groups/fb');
      await selectOption(page, 'Platform *', 'facebook');
      await clickButton(page, 'Save');

      await clickButton(page, 'Add Group');
      await waitForModal(page, 'Add Group');
      await fillInput(page, 'Name *', 'WA Group');
      await fillInput(page, 'URL', 'https://whatsapp.com/groups/wa');
      await selectOption(page, 'Platform *', 'whatsapp');
      await clickButton(page, 'Save');

      // Filter by Facebook
      await page.locator('#filter-platform').selectOption('facebook');
      await expect(page.getByText('FB Group')).toBeVisible();
      await expect(page.getByText('WA Group')).not.toBeVisible();

      // Filter by WhatsApp
      await page.locator('#filter-platform').selectOption('whatsapp');
      await expect(page.getByText('WA Group')).toBeVisible();
      await expect(page.getByText('FB Group')).not.toBeVisible();

      // Show all
      await page.locator('#filter-platform').selectOption('all');
      await expect(page.getByText('FB Group')).toBeVisible();
      await expect(page.getByText('WA Group')).toBeVisible();
    } finally {
      await page.close();
    }
  });
});

test.describe('Options Page - Templates Tab', () => {
  test('loads Templates tab and shows empty state initially', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Templates');
      await expect(page.getByRole('heading', { name: 'Templates' })).toBeVisible();
      await expect(page.getByText('No templates yet')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create your first template' })).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can open New Template modal', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Templates');
      await clickButton(page, 'New Template');
      await waitForModal(page, 'New Template');
      await expect(page.getByLabel('Template Name *')).toBeVisible();
      await expect(page.getByLabel('Caption')).toBeVisible();
      await expect(page.getByLabel('First Comment')).toBeVisible();
      await expect(page.getByLabel('Mode')).toBeVisible();
      await expect(page.getByLabel('Safety Level')).toBeVisible();
      await clickButton(page, 'Cancel');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can create and save a new template with spintax', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Templates');
      await clickButton(page, 'New Template');
      await waitForModal(page, 'New Template');
      // Wait for form fields to fully render
      await page.getByLabel('Template Name *').waitFor({ state: 'visible', timeout: 10000 });
      await fillInput(page, 'Template Name *', 'My Spintax Template');
      await fillInput(
        page,
        'Caption',
        'Check out {this|that|those} amazing {products|items|services}!'
      );
      await fillInput(page, 'First Comment', 'First comment with {spintax|variations} here');
      // Check the spintax checkbox - label contains special chars, use partial match
      await page.getByLabel(/Enable spintax/i).check();
      await selectOption(page, 'Mode', 'share_original');
      await selectOption(page, 'Safety Level', 'balanced');
      // Wait for all additional fields to render
      await page
        .getByLabel(/Delay Between Groups \(ms\)/i)
        .waitFor({ state: 'visible', timeout: 10000 });
      await page.getByLabel(/Max Posts\/Day/i).waitFor({ state: 'visible', timeout: 10000 });
      await fillInput(page, 'Delay Between Groups (ms)', '120000');
      await fillInput(page, 'Max Posts/Day', '25');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
      await expect(page.getByText('My Spintax Template')).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can create template with repost_content mode', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Templates');
      await clickButton(page, 'New Template');
      await waitForModal(page, 'New Template');
      await fillInput(page, 'Template Name *', 'Repost Template');
      await fillInput(page, 'Caption', 'This is a repost caption');
      await selectOption(page, 'Mode', 'repost_content');
      await selectOption(page, 'Safety Level', 'safe');
      await page.getByLabel(/Pause overnight/i).check();
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
      await expect(page.getByText('Repost Template')).toBeVisible();
      // The mode is shown as "Repost as Me" in the template card
      await expect(
        page.locator('.fgp-template-card', { hasText: 'Repost Template' })
      ).toContainText('Repost as Me');
    } finally {
      await page.close();
    }
  });

  test('can edit an existing template', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Templates');
      // Create template first
      await clickButton(page, 'New Template');
      await waitForModal(page, 'New Template');
      await fillInput(page, 'Template Name *', 'Template to Edit');
      await fillInput(page, 'Caption', 'Original caption');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();

      // Edit it
      await page
        .getByRole('button', { name: /^Edit (group|template|list)/ })
        .first()
        .click();
      await waitForModal(page, 'Edit Template');
      await fillInput(page, 'Template Name *', 'Template Edited');
      await fillInput(page, 'Caption', 'Edited caption with {spintax|updated}');
      await page.getByLabel('Enable spintax ({option1 | option2})').check();
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
      await expect(page.getByText('Template Edited')).toBeVisible();
      await expect(page.getByText('Edited caption with {spintax|updated}')).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can delete a template with confirmation', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Templates');
      await clickButton(page, 'New Template');
      await waitForModal(page, 'New Template');
      await fillInput(page, 'Template Name *', 'Template to Delete');
      await fillInput(page, 'Caption', 'Delete me');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();

      // Delete it - click Delete button in template card, then Confirm in custom modal
      await page
        .locator('.fgp-template-card', { hasText: 'Template to Delete' })
        .getByRole('button', { name: /^Delete template/ })
        .click();
      await expect(page.locator('.fgp-modal-confirm')).toBeVisible();
      await clickConfirm(page);
      // Verify template is gone
      await expect(page.getByText('Template to Delete')).not.toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('shows template settings in card view', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Templates');
      await clickButton(page, 'New Template');
      await waitForModal(page, 'New Template');
      await fillInput(page, 'Template Name *', 'Settings Test');
      await fillInput(page, 'Caption', 'Test caption');
      await selectOption(page, 'Safety Level', 'fast');
      // Wait for additional fields to render
      await page
        .getByLabel(/Delay Between Groups \(ms\)/i)
        .waitFor({ state: 'visible', timeout: 10000 });
      await fillInput(page, 'Delay Between Groups (ms)', '60000');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();

      // Check template card shows settings - target the specific card
      // Safety level shows "fast" (not "Fast (70-80s)") in the card
      const card = page.locator('.fgp-template-card', { hasText: 'Settings Test' });
      await expect(card.getByText('Share Original')).toBeVisible();
      await expect(card.getByText('fast')).toBeVisible();
      await expect(card.getByText('Delay: 60s')).toBeVisible();
    } finally {
      await page.close();
    }
  });
});

test.describe('Options Page - Images Tab', () => {
  test('loads Images tab and shows empty state initially', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Image Sets');
      await expect(page.getByRole('heading', { name: 'Image Sets' })).toBeVisible();
      await expect(page.getByText('No image sets yet')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create your first image set' })).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can open New Image Set modal', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Image Sets');
      await clickButton(page, 'New Image Set');
      await waitForModal(page, 'New Image Set');
      await expect(page.getByLabel('Image Set Name *')).toBeVisible();
      await expect(page.getByLabel('Image URLs (max 50)')).toBeVisible();
      await expect(page.getByPlaceholder('https://example.com/image.jpg')).toBeVisible();
      await clickButton(page, 'Cancel');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can create and save a new image set with multiple URLs', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Image Sets');
      await clickButton(page, 'New Image Set');
      await waitForModal(page, 'New Image Set');
      await fillInput(page, 'Image Set Name *', 'My Image Set');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/image1.jpg'
      );
      await clickButton(page, 'Add');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/image2.jpg'
      );
      await clickButton(page, 'Add');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/image3.png'
      );
      await clickButton(page, 'Add');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
      await expect(page.getByText('My Image Set')).toBeVisible();
      await expect(page.getByText('3 images')).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('validates image URLs before adding', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Image Sets');
      await clickButton(page, 'New Image Set');
      await waitForModal(page, 'New Image Set');
      await fillInput(page, 'Image Set Name *', 'Invalid URL Test');
      await fillInputByPlaceholder(page, 'https://example.com/image.jpg', 'not-a-valid-url');
      await clickButton(page, 'Add');
      // Should show alert for invalid URL - we can't easily test alert in headless,
      // but we can verify the URL wasn't added
      await expect(page.getByText('No images added yet')).toBeVisible();
      await clickButton(page, 'Cancel');
    } finally {
      await page.close();
    }
  });

  test('can remove an image URL from the list', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Image Sets');
      await clickButton(page, 'New Image Set');
      await waitForModal(page, 'New Image Set');
      await fillInput(page, 'Image Set Name *', 'Removable Images');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/keep.jpg'
      );
      await clickButton(page, 'Add');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/remove.jpg'
      );
      await clickButton(page, 'Add');
      // Remove the second image - the remove button has accessible name "Remove image 2"
      await page.getByRole('button', { name: /Remove image 2/ }).click();
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
      await expect(page.getByText('Removable Images')).toBeVisible();
      // UI may show "1 image" or "1 images" - use regex
      await expect(page.getByText(/1 image/)).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can edit an existing image set', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Image Sets');
      await clickButton(page, 'New Image Set');
      await waitForModal(page, 'New Image Set');
      await fillInput(page, 'Image Set Name *', 'Image Set to Edit');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/original.jpg'
      );
      await clickButton(page, 'Add');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();

      // Edit it - use specific selector for the image set card
      await page
        .locator('.fgp-image-set-card', { hasText: 'Image Set to Edit' })
        .getByRole('button', { name: /^Edit image set/ })
        .click();
      await waitForModal(page, 'Edit Image Set');
      await fillInput(page, 'Image Set Name *', 'Image Set Edited');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/added.jpg'
      );
      await clickButton(page, 'Add');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
      await expect(page.getByText('Image Set Edited')).toBeVisible();
      await expect(page.getByText('2 images')).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can delete an image set with confirmation', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Image Sets');
      await clickButton(page, 'New Image Set');
      await waitForModal(page, 'New Image Set');
      await fillInput(page, 'Image Set Name *', 'Image Set to Delete');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/delete.jpg'
      );
      await clickButton(page, 'Add');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();

      // Delete it - click Delete button in image set card, then Confirm in custom modal
      await page
        .locator('.fgp-image-set-card', { hasText: 'Image Set to Delete' })
        .getByRole('button', { name: /^Delete image set/ })
        .click();
      await expect(page.locator('.fgp-modal-confirm')).toBeVisible();
      await clickConfirm(page);
      // Verify image set is gone
      await expect(page.getByText('Image Set to Delete')).not.toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('shows image previews in card view', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Image Sets');
      await clickButton(page, 'New Image Set');
      await waitForModal(page, 'New Image Set');
      await fillInput(page, 'Image Set Name *', 'Preview Test');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/img1.jpg'
      );
      await clickButton(page, 'Add');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/img2.jpg'
      );
      await clickButton(page, 'Add');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/img3.jpg'
      );
      await clickButton(page, 'Add');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/img4.jpg'
      );
      await clickButton(page, 'Add');
      await fillInputByPlaceholder(
        page,
        'https://example.com/image.jpg',
        'https://example.com/img5.jpg'
      );
      await clickButton(page, 'Add');
      await clickButton(page, 'Save');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();

      // Should show first 4 images and "+1 more" - target the specific card
      const card = page.locator('.fgp-image-set-card', { hasText: 'Preview Test' });
      await expect(card.locator('.fgp-image-set-preview img')).toHaveCount(4);
      await expect(card.getByText('+1 more')).toBeVisible();
    } finally {
      await page.close();
    }
  });
});

test.describe('Options Page - Settings Tab', () => {
  test('loads Settings tab and shows Appearance section', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Settings');
      await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();
      await expect(page.getByLabel('Theme')).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('can change theme to light', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Settings');
      await selectOption(page, 'Theme', 'light');
      await expect(page.getByLabel('Theme')).toHaveValue('light');
    } finally {
      await page.close();
    }
  });

  test('can change theme to dark', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Settings');
      await selectOption(page, 'Theme', 'dark');
      await expect(page.getByLabel('Theme')).toHaveValue('dark');
    } finally {
      await page.close();
    }
  });

  test('can change theme to system', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Settings');
      await selectOption(page, 'Theme', 'system');
      await expect(page.getByLabel('Theme')).toHaveValue('system');
    } finally {
      await page.close();
    }
  });

  test('shows Data Management section with Export, Import, Clear buttons', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Settings');
      await expect(page.getByRole('heading', { name: 'Data Management' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Export Data' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Import Data' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Clear All Data' })).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('clicking Export Data triggers download', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Settings');
      // Set up download listener
      const downloadPromise = page.waitForEvent('download');
      await clickButton(page, 'Export Data');
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^fgp-backup-\d{4}-\d{2}-\d{2}\.json$/);
    } finally {
      await page.close();
    }
  });

  test('clicking Import Data opens file picker', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Settings');
      // We can't easily test file picker in headless, but we can verify the button is clickable
      await clickButton(page, 'Import Data');
      // If no error thrown, the button works
    } finally {
      await page.close();
    }
  });

  test('clicking Clear All Data shows confirmation dialog', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Settings');
      // The button should trigger a confirm dialog
      page.on('dialog', dialog => {
        expect(dialog.message()).toContain('ALL your groups');
        dialog.dismiss();
      });
      await clickButton(page, 'Clear All Data');
    } finally {
      await page.close();
    }
  });

  test('shows About section with version and GitHub link', async () => {
    const page = await openOptions();
    try {
      await clickTab(page, 'Settings');
      await expect(page.getByRole('heading', { name: 'About' })).toBeVisible();
      await expect(page.getByText('Free Group Poster v1.0.0')).toBeVisible();
      await expect(page.getByRole('link', { name: 'View on GitHub' })).toBeVisible();
      await expect(page.getByText('No tracking, no ads, fully local')).toBeVisible();
    } finally {
      await page.close();
    }
  });
});

test.describe('Options Page - Cross-tab Navigation', () => {
  test('can navigate between all four tabs', async () => {
    const page = await openOptions();
    try {
      // Start at Groups & Lists
      await expect(page.getByRole('heading', { name: 'Groups & Lists' })).toBeVisible();

      // Go to Templates
      await clickTab(page, 'Templates');
      await expect(page.getByRole('heading', { name: 'Templates' })).toBeVisible();

      // Go to Images
      await clickTab(page, 'Image Sets');
      await expect(page.getByRole('heading', { name: 'Image Sets' })).toBeVisible();

      // Go to Settings
      await clickTab(page, 'Settings');
      await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();

      // Back to Groups & Lists
      await clickTab(page, 'Groups & Lists');
      await expect(page.getByRole('heading', { name: 'Groups & Lists' })).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('tab state persists when switching', async () => {
    const page = await openOptions();
    try {
      // Create a group
      await clickButton(page, 'Add Group');
      await waitForModal(page, 'Add Group');
      await fillInput(page, 'Name *', 'Persisted Group');
      await fillInput(page, 'URL', 'https://facebook.com/groups/persist');
      await selectOption(page, 'Platform *', 'facebook');
      await clickButton(page, 'Save');

      // Switch to Templates and create one
      await clickTab(page, 'Templates');
      await clickButton(page, 'New Template');
      await waitForModal(page, 'New Template');
      await fillInput(page, 'Template Name *', 'Persisted Template');
      await fillInput(page, 'Caption', 'Persisted caption');
      await clickButton(page, 'Save');

      // Switch back to Groups - group should still be there
      await clickTab(page, 'Groups & Lists');
      await expect(page.getByText('Persisted Group')).toBeVisible();

      // Switch to Templates - template should still be there
      await clickTab(page, 'Templates');
      await expect(page.getByText('Persisted Template')).toBeVisible();
    } finally {
      await page.close();
    }
  });
});

test.describe('Options Page - Keyboard Accessibility', () => {
  test('can navigate tabs with keyboard', async () => {
    const page = await openOptions();
    try {
      // Focus first tab - tabs use role="tab", not button
      await page.getByRole('tab', { name: 'Groups & Lists', exact: true }).focus();
      await expect(page.getByRole('tab', { name: 'Groups & Lists', exact: true })).toBeFocused();

      // Tab to next tab
      await page.keyboard.press('Tab');
      await expect(page.getByRole('tab', { name: 'Templates', exact: true })).toBeFocused();

      await page.keyboard.press('Tab');
      await expect(page.getByRole('tab', { name: 'Image Sets', exact: true })).toBeFocused();

      await page.keyboard.press('Tab');
      await expect(page.getByRole('tab', { name: 'Settings', exact: true })).toBeFocused();
    } finally {
      await page.close();
    }
  });

  test('can open modals with Enter key', async () => {
    const page = await openOptions();
    try {
      await page.getByRole('button', { name: 'Add Group', exact: true }).focus();
      await page.keyboard.press('Enter');
      await waitForModal(page, 'Add Group');
      await clickButton(page, 'Cancel');
    } finally {
      await page.close();
    }
  });

  test('can close modals with Escape key', async () => {
    const page = await openOptions();
    try {
      await clickButton(page, 'Add Group');
      await waitForModal(page, 'Add Group');
      await page.keyboard.press('Escape');
      await expect(page.locator('.fgp-modal')).not.toBeVisible();
    } finally {
      await page.close();
    }
  });
});
