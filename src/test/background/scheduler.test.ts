import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduledShare } from '../../shared/types';
import { DEFAULT_SHARE_SETTINGS } from '../../shared/constants';

const mocks = vi.hoisted(() => ({
  executeShareJob: vi.fn(),
  recoverJobs: vi.fn(),
  isRunnerLive: vi.fn(() => false),
}));

vi.mock('../../background/job-runner', () => ({
  executeShareJob: mocks.executeShareJob,
  recoverJobs: mocks.recoverJobs,
  isRunnerLive: mocks.isRunnerLive,
}));

import { clearAllData, set } from '../../shared/storage';
import { processScheduledShares } from '../../background/scheduler';

function makeShare(overrides: Partial<ScheduledShare>): ScheduledShare {
  return {
    id: 'share_test_tick',
    postUrl: 'https://facebook.com/groups/1/posts/2',
    postPreview: {
      url: 'https://facebook.com/groups/1/posts/2',
      authorName: '',
      authorProfileUrl: '',
      text: '',
      images: [],
      isReel: false,
      isVideo: false,
      postedAt: Date.now(),
    },
    groupListId: 'list_test',
    groupIds: ['g1'],
    settings: DEFAULT_SHARE_SETTINGS,
    scheduledAt: Date.now(),
    createdAt: Date.now(),
    status: 'pending',
    ...overrides,
  };
}

describe('processScheduledShares tick', () => {
  beforeEach(async () => {
    await clearAllData();
    vi.clearAllMocks();
    mocks.isRunnerLive.mockReturnValue(false);
  });

  it('waits for nextRunAt before advancing a running job', async () => {
    await set(
      'scheduledShares',
      makeShare({ status: 'running', nextRunAt: Date.now() + 120_000 }),
      'share_test_tick'
    );

    await processScheduledShares();

    expect(mocks.executeShareJob).not.toHaveBeenCalled();
  });

  it('runs a running job whose nextRunAt has passed', async () => {
    await set(
      'scheduledShares',
      makeShare({ status: 'running', nextRunAt: Date.now() - 1000 }),
      'share_test_tick'
    );

    await processScheduledShares();

    expect(mocks.executeShareJob).toHaveBeenCalledWith('share_test_tick');
  });

  it('runs due pending jobs and skips live runners', async () => {
    await set('scheduledShares', makeShare({ status: 'pending' }), 'share_test_tick');
    mocks.isRunnerLive.mockReturnValue(true);

    await processScheduledShares();
    expect(mocks.executeShareJob).not.toHaveBeenCalled();

    mocks.isRunnerLive.mockReturnValue(false);
    await processScheduledShares();
    expect(mocks.executeShareJob).toHaveBeenCalledWith('share_test_tick');
  });
});
