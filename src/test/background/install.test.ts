import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mocked so importing the background entry point does not pull in the whole network
// of handlers; we only care that install opens the real options page.
vi.mock('../../background/scheduler', () => ({
  setupAlarms: vi.fn(),
  processScheduledShares: vi.fn(),
}));
vi.mock('../../background/messages', () => ({
  setupMessageHandlers: vi.fn(),
  initializeBackground: vi.fn(),
}));

type InstalledListener = (details: { reason: string }) => Promise<void>;

describe('background service worker install', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('opens the options page through chrome.runtime.openOptionsPage', async () => {
    const addListener = chrome.runtime.onInstalled.addListener as unknown as {
      mock: { calls: Array<[InstalledListener]> };
    };
    await import('../../background/index');

    const listener = addListener.mock.calls[0]?.[0];
    if (!listener) throw new Error('onInstalled listener was not registered');
    await listener({ reason: 'install' });

    expect(chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1);
    // options.html does not exist in the build; options_page is src/options/index.html.
    expect(chrome.runtime.getURL).not.toHaveBeenCalledWith('options.html');
  });
});
