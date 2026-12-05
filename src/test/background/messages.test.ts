import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostPreview, ScheduledShare } from '../../shared/types';
import { DEFAULT_SHARE_SETTINGS } from '../../shared/constants';
import { clearAllData, get } from '../../shared/storage';

const mocks = vi.hoisted(() => ({ notifyUser: vi.fn(), executeShareJob: vi.fn() }));

vi.mock('../../background/notifications', () => ({ notifyUser: mocks.notifyUser }));
vi.mock('../../background/job-runner', () => ({
  executeShareJob: mocks.executeShareJob,
  recoverJobs: vi.fn(),
}));
vi.mock('../../background/share-executor', () => ({ performShareInContentScript: vi.fn() }));

import { handleScheduleShare } from '../../background/messages';

const PREVIEW: PostPreview = {
  url: 'https://facebook.com/groups/1/posts/2',
  authorName: 'Author',
  authorProfileUrl: '',
  text: 'Post',
  images: [],
  isReel: false,
  isVideo: false,
  postedAt: Date.now(),
};

describe('SCHEDULE_SHARE', () => {
  beforeEach(async () => {
    await clearAllData();
    vi.clearAllMocks();
  });

  it('merges partial settings with the shared defaults before storing', async () => {
    const responses: Array<{ success: boolean; data?: unknown; error?: string }> = [];
    await handleScheduleShare(
      {
        postUrl: PREVIEW.url,
        postPreview: PREVIEW,
        groupListId: 'list_test',
        settings: { caption: 'Hello groups' },
        scheduledAt: Date.now(),
      },
      response => responses.push(response)
    );

    expect(responses[0]?.success).toBe(true);
    const shareId = responses[0]?.data;
    if (typeof shareId !== 'string') throw new Error('expected a share id');
    const stored = await get<ScheduledShare>('scheduledShares', shareId);
    expect(stored?.settings.caption).toBe('Hello groups');
    expect(stored?.settings.safetyLevel).toBe(DEFAULT_SHARE_SETTINGS.safetyLevel);
    expect(stored?.settings.delayBetweenGroups).toBe(DEFAULT_SHARE_SETTINGS.delayBetweenGroups);
    expect(stored?.settings.maxPostsPerDay).toBe(DEFAULT_SHARE_SETTINGS.maxPostsPerDay);
    expect(stored?.settings.overnightStart).toBe(DEFAULT_SHARE_SETTINGS.overnightStart);
    expect(mocks.executeShareJob).toHaveBeenCalledWith(shareId);
  });

  it('rejects an invalid post URL', async () => {
    const responses: Array<{ success: boolean; error?: string }> = [];
    await handleScheduleShare(
      {
        postUrl: 'https://evil.example/post',
        postPreview: PREVIEW,
        groupListId: 'list_test',
        settings: {},
        scheduledAt: Date.now(),
      },
      response => responses.push(response)
    );

    expect(responses[0]?.success).toBe(false);
    expect(responses[0]?.error).toContain('Invalid Facebook post URL');
  });

  it('rejects an expired schedule time', async () => {
    const responses: Array<{ success: boolean; error?: string }> = [];
    await handleScheduleShare(
      {
        postUrl: PREVIEW.url,
        postPreview: PREVIEW,
        groupListId: 'list_test',
        settings: {},
        scheduledAt: 0,
      },
      response => responses.push(response)
    );

    expect(responses[0]?.success).toBe(false);
    expect(responses[0]?.error).toContain('Invalid or expired schedule time');
  });
});
