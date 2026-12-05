import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Group,
  JobCheckpoint,
  PostPreview,
  ScheduledShare,
  ShareSettings,
} from '../../shared/types';
import { DEFAULT_SHARE_SETTINGS, DEFAULT_USER_SETTINGS } from '../../shared/constants';
import { localDateKey } from '../../shared/date';

const mocks = vi.hoisted(() => ({
  performShareInContentScript: vi.fn(),
  notifyUser: vi.fn(),
  isOvernightPause: vi.fn(() => false),
  getOvernightPauseEndTime: vi.fn((): Date | null => null),
  calculateDelay: vi.fn(() => 60_000),
}));

// The overnight/delay algorithm has its own tests; here we control the schedule.
vi.mock('../../background/utils', () => ({
  calculateDelay: mocks.calculateDelay,
  isOvernightPause: mocks.isOvernightPause,
  getOvernightPauseEndTime: mocks.getOvernightPauseEndTime,
  sleep: async () => {},
  waitForOvernightPauseEnd: async () => {},
}));
vi.mock('../../background/share-executor', () => ({
  performShareInContentScript: mocks.performShareInContentScript,
}));
vi.mock('../../background/notifications', () => ({ notifyUser: mocks.notifyUser }));

import {
  clearAllData,
  get,
  getDailyPosts,
  getJobCheckpoints,
  set,
  setJobCheckpoint,
} from '../../shared/storage';
import { executeShareJob, recoverJobs } from '../../background/job-runner';

const SETTINGS: ShareSettings = {
  ...DEFAULT_SHARE_SETTINGS,
  safetyLevel: 'fast',
  delayBetweenGroups: 5000,
  overnightPause: false,
  maxPostsPerDay: 20,
};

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

function makeGroup(id: string, name = `Group ${id}`): Group {
  return {
    id,
    name,
    url: `https://facebook.com/groups/${id}`,
    platform: 'facebook',
    addedAt: Date.now(),
  };
}

function makeShare(overrides: Partial<ScheduledShare> = {}): ScheduledShare {
  return {
    id: 'share_test_1',
    postUrl: PREVIEW.url,
    postPreview: PREVIEW,
    groupListId: 'list_test',
    groupIds: ['g1'],
    settings: SETTINGS,
    scheduledAt: Date.now(),
    createdAt: Date.now(),
    status: 'pending',
    progress: {
      totalGroups: 1,
      completedGroups: 0,
      successfulGroups: 0,
      failedGroups: 0,
      errors: [],
      startedAt: 111,
    },
    ...overrides,
  };
}

async function seed(groups: Group[], share: ScheduledShare): Promise<void> {
  for (const group of groups) await set('groups', group, group.id);
  await set('scheduledShares', share, share.id);
}

async function loadShare(id: string): Promise<ScheduledShare> {
  const share = await get<ScheduledShare>('scheduledShares', id);
  if (!share) throw new Error('share not found');
  return share;
}

describe('executeShareJob', () => {
  beforeEach(async () => {
    await clearAllData();
    vi.clearAllMocks();
    mocks.performShareInContentScript.mockResolvedValue({ success: true });
    mocks.isOvernightPause.mockReturnValue(false);
    mocks.getOvernightPauseEndTime.mockReturnValue(null);
  });

  it("ignores yesterday's daily counter so today's shares still run", async () => {
    const share = makeShare({ groupIds: ['g1'], settings: { ...SETTINGS, maxPostsPerDay: 3 } });
    await seed([makeGroup('g1')], share);
    // 50 posts "yesterday" would block every group if the rollover were skipped.
    await set('dailyPosts', 50);
    await set('dailyPostsDate', '2000-01-01');

    await executeShareJob(share.id);

    expect(mocks.performShareInContentScript).toHaveBeenCalledTimes(1);
    expect((await loadShare(share.id)).status).toBe('completed');
    expect(await getDailyPosts()).toBe(1);
  });

  it('never reports completed when a non-recoverable anomaly aborts on the last group', async () => {
    const share = makeShare({ groupIds: ['g1'] });
    await seed([makeGroup('g1', 'Only Group')], share);
    mocks.performShareInContentScript.mockResolvedValue({
      success: false,
      error: 'Anomaly: captcha challenge',
      anomaly: { type: 'captcha', message: 'captcha', recoverable: false },
    });

    await executeShareJob(share.id);

    const stored = await loadShare(share.id);
    expect(stored.status).toBe('failed');
    expect(stored.progress?.completedGroups).toBe(1);
    expect(stored.progress?.failedGroups).toBe(1);
    expect(stored.progress?.successfulGroups).toBe(0);
    expect(stored.progress?.startedAt).toBe(111);
    expect(mocks.notifyUser).toHaveBeenCalledWith(
      share.id,
      'failed',
      1,
      'Anomaly: captcha challenge'
    );
    expect(await getJobCheckpoints()).toEqual({});
  });

  it('stops at the daily limit as interrupted without posting', async () => {
    const share = makeShare({
      groupIds: ['g1', 'g2'],
      settings: { ...SETTINGS, maxPostsPerDay: 1 },
    });
    await seed([makeGroup('g1'), makeGroup('g2')], share);
    await set('dailyPosts', 1);
    await set('dailyPostsDate', localDateKey());

    await executeShareJob(share.id);

    const stored = await loadShare(share.id);
    expect(mocks.performShareInContentScript).not.toHaveBeenCalled();
    expect(stored.status).toBe('interrupted');
    expect(stored.progress?.errors[0]?.error).toBe('Daily post limit reached');
    expect(mocks.notifyUser).toHaveBeenCalledWith(
      share.id,
      'interrupted',
      2,
      'Daily post limit reached'
    );
  });

  it('processes one group per tick and schedules the next run instead of sleeping', async () => {
    const share = makeShare({ groupIds: ['g1', 'g2'] });
    await seed([makeGroup('g1'), makeGroup('g2')], share);

    await executeShareJob(share.id);

    expect(mocks.performShareInContentScript).toHaveBeenCalledTimes(1);
    const afterFirstTick = await loadShare(share.id);
    expect(afterFirstTick.status).toBe('running');
    expect(afterFirstTick.nextRunAt).toBeGreaterThanOrEqual(Date.now() + 59_000);
    expect(afterFirstTick.progress?.completedGroups).toBe(1);

    await executeShareJob(share.id);

    expect(mocks.performShareInContentScript).toHaveBeenCalledTimes(2);
    const afterSecondTick = await loadShare(share.id);
    expect(afterSecondTick.status).toBe('completed');
    expect(afterSecondTick.nextRunAt).toBeUndefined();
    expect(afterSecondTick.progress?.completedGroups).toBe(2);
  });

  it('requires confirmation for each destination even if stored settings disable it', async () => {
    const share = makeShare({ groupIds: ['g1'] });
    await seed([makeGroup('g1')], share);
    await set('userSettings', { ...DEFAULT_USER_SETTINGS, confirmBeforeShare: false });

    await executeShareJob(share.id);

    expect(mocks.performShareInContentScript.mock.calls[0]?.[4]).toBe(true);
  });

  it('expands Spintax for the selected group without changing the saved caption', async () => {
    const share = makeShare({
      groupIds: ['g1'],
      settings: { ...SETTINGS, caption: 'Hello {there|friend}', useSpintax: true },
    });
    await seed([makeGroup('g1')], share);

    await executeShareJob(share.id);

    const executedSettings = mocks.performShareInContentScript.mock.calls[0]?.[3] as
      ShareSettings | undefined;
    expect(executedSettings?.caption).toMatch(/^Hello (there|friend)$/);
    expect((await loadShare(share.id)).settings.caption).toBe('Hello {there|friend}');
  });

  it('records a declined destination without counting it as posted or retryable', async () => {
    const share = makeShare({ groupIds: ['g1'] });
    await seed([makeGroup('g1')], share);
    mocks.performShareInContentScript.mockResolvedValue({
      success: false,
      cancelled: true,
      error: 'Posting cancelled by user',
    });

    await executeShareJob(share.id);

    const stored = await loadShare(share.id);
    expect(stored.status).toBe('completed');
    expect(stored.progress?.successfulGroups).toBe(0);
    expect(stored.progress?.errors[0]?.retryable).toBe(false);
    expect(await getDailyPosts()).toBe(0);
    expect(mocks.notifyUser).toHaveBeenCalledWith(
      share.id,
      'completed',
      1,
      'Posted to 0 of 1 groups; 1 skipped or failed.'
    );
  });

  it('refuses to send a Facebook share to a group from another platform', async () => {
    const share = makeShare({ groupIds: ['g1'] });
    await seed([{ ...makeGroup('g1'), platform: 'whatsapp' }], share);

    await executeShareJob(share.id);

    expect(mocks.performShareInContentScript).not.toHaveBeenCalled();
    const stored = await loadShare(share.id);
    expect(stored.status).toBe('failed');
    expect(stored.progress?.errors[0]?.error).toContain('Only Facebook groups');
  });

  it('refuses the unsupported repost-content mode instead of sharing the original', async () => {
    const share = makeShare({
      groupIds: ['g1'],
      settings: { ...SETTINGS, mode: 'repost_content' },
    });
    await seed([makeGroup('g1')], share);

    await executeShareJob(share.id);

    expect(mocks.performShareInContentScript).not.toHaveBeenCalled();
    const stored = await loadShare(share.id);
    expect(stored.status).toBe('failed');
    expect(stored.progress?.errors[0]?.error).toContain('Post as me mode is not supported');
  });

  it('schedules the overnight resume instead of waiting inside the worker', async () => {
    const share = makeShare({ groupIds: ['g1'] });
    await seed([makeGroup('g1')], share);
    const resumeAt = Date.now() + 3_600_000;
    mocks.isOvernightPause.mockReturnValue(true);
    mocks.getOvernightPauseEndTime.mockReturnValue(new Date(resumeAt));

    await executeShareJob(share.id);

    expect(mocks.performShareInContentScript).not.toHaveBeenCalled();
    const stored = await loadShare(share.id);
    expect(stored.status).toBe('running');
    expect(stored.nextRunAt).toBe(resumeAt);
  });

  it('resumes from a checkpoint without re-posting completed groups', async () => {
    const share = makeShare({ groupIds: ['g1', 'g2'] });
    await seed([makeGroup('g1'), makeGroup('g2')], share);
    const checkpoint: JobCheckpoint = {
      shareId: share.id,
      jobState: { status: 'selecting-group', groupId: 'g1', attempt: 1 },
      completedGroups: [{ groupId: 'g1', groupName: 'Group g1', success: true, timestamp: 1 }],
      currentGroupIndex: 1,
      updatedAt: Date.now(),
    };
    await setJobCheckpoint(checkpoint);

    await executeShareJob(share.id);

    expect(mocks.performShareInContentScript).toHaveBeenCalledTimes(1);
    expect(mocks.performShareInContentScript.mock.calls[0]?.[1]).toBe('g2');
    const stored = await loadShare(share.id);
    expect(stored.status).toBe('completed');
    expect(stored.progress?.completedGroups).toBe(2);
    expect(stored.progress?.successfulGroups).toBe(2);
  });

  it('never retries a group that was in flight when the worker died', async () => {
    const share = makeShare({ groupIds: ['g1', 'g2'] });
    await seed([makeGroup('g1'), makeGroup('g2')], share);
    const checkpoint: JobCheckpoint = {
      shareId: share.id,
      jobState: { status: 'posting', groupId: 'g1' },
      completedGroups: [],
      currentGroupIndex: 0,
      inFlightGroupId: 'g1',
      inFlightIndex: 0,
      updatedAt: Date.now(),
    };
    await setJobCheckpoint(checkpoint);

    await executeShareJob(share.id);

    expect(mocks.performShareInContentScript).toHaveBeenCalledTimes(1);
    expect(mocks.performShareInContentScript.mock.calls[0]?.[1]).toBe('g2');
    const stored = await loadShare(share.id);
    expect(stored.status).toBe('completed');
    expect(stored.progress?.completedGroups).toBe(2);
    expect(stored.progress?.failedGroups).toBe(1);
    expect(stored.progress?.errors[0]?.groupName).toBe('Group g1');
    expect(stored.progress?.errors[0]?.error).toContain('may or may not have posted');
  });
});

describe('recoverJobs', () => {
  beforeEach(async () => {
    await clearAllData();
    vi.clearAllMocks();
  });

  it('turns an orphaned running share into a pending resume and records the in-flight group', async () => {
    const share = makeShare({ groupIds: ['g1', 'g2'], status: 'running' });
    await seed([makeGroup('g1'), makeGroup('g2')], share);
    await setJobCheckpoint({
      shareId: share.id,
      jobState: { status: 'posting', groupId: 'g1' },
      completedGroups: [],
      currentGroupIndex: 0,
      inFlightGroupId: 'g1',
      inFlightIndex: 0,
      updatedAt: Date.now(),
    });

    await recoverJobs();

    const stored = await loadShare(share.id);
    expect(stored.status).toBe('pending');
    const checkpoints = await getJobCheckpoints();
    const recovered = checkpoints[share.id];
    expect(recovered?.inFlightGroupId).toBeUndefined();
    expect(recovered?.currentGroupIndex).toBe(1);
    expect(recovered?.completedGroups[0]?.error).toContain('may or may not have posted');
  });

  it('interrupts a running share that has no checkpoint instead of leaving it running', async () => {
    const share = makeShare({ status: 'running' });
    await seed([makeGroup('g1')], share);

    await recoverJobs();

    expect((await loadShare(share.id)).status).toBe('interrupted');
  });

  it('clears and finalises a checkpoint that reached a terminal state', async () => {
    const share = makeShare({ status: 'running' });
    await seed([makeGroup('g1')], share);
    await setJobCheckpoint({
      shareId: share.id,
      jobState: {
        status: 'failed',
        reason: 'captcha',
        failedAt: Date.now(),
        partialResults: [],
      },
      completedGroups: [],
      currentGroupIndex: 0,
      updatedAt: Date.now(),
    });

    await recoverJobs();

    expect((await loadShare(share.id)).status).toBe('failed');
    expect(await getJobCheckpoints()).toEqual({});
  });
});
