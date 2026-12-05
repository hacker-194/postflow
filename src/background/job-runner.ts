/**
 * Job Runner
 * Executes share jobs one group per alarm tick.
 *
 * MV3 service workers are killed after ~30s idle and pending timers do not keep them
 * alive, so the runner never sleeps between groups or overnight. It persists a
 * `nextRunAt` and the 1-minute alarm resumes the job when it is due.
 */

import { logger } from '../shared/logger';
import type {
  ScheduledShare,
  ShareProgress,
  GroupResult,
  Group,
  JobCheckpoint,
  ShareJobState,
  ShareJobStatus,
  FailureReason,
} from '../shared/types';
import {
  get,
  set,
  getAll,
  getGroups,
  getGroupsForList,
  setJobCheckpoint,
  deleteJobCheckpoint,
  incrementDailyPosts,
  getDailyPosts,
} from '../shared/storage';
import { transition, createInitialState } from '../shared/state-machine';
import { expandSpintax, parseSpintax } from '../shared/spintax';
import { calculateDelay, getOvernightPauseEndTime, isOvernightPause } from './utils';
import { performShareInContentScript } from './share-executor';
import { notifyUser } from './notifications';

const INTERRUPTED_GROUP_ERROR = 'Interrupted - may or may not have posted; check manually';

type NotificationStatus = 'completed' | 'failed' | 'interrupted';

// Track live runners so the alarm can tell a working job from an orphaned one.
const liveRunners = new Set<string>();

export function markRunnerLive(shareId: string): void {
  liveRunners.add(shareId);
}

export function markRunnerDead(shareId: string): void {
  liveRunners.delete(shareId);
}

export function isRunnerLive(shareId: string): boolean {
  return liveRunners.has(shareId);
}

/**
 * A checkpoint saved while the worker died mid-share still names the group that was
 * in flight. It must never be retried automatically (the post may already exist), so
 * record it as failed and advance past it.
 */
export function recordInterruptedInFlight(checkpoint: JobCheckpoint): JobCheckpoint {
  if (!checkpoint.inFlightGroupId) return checkpoint;

  const groupId = checkpoint.inFlightGroupId;
  const alreadyRecorded = checkpoint.completedGroups.some(result => result.groupId === groupId);
  const inFlightIndex = checkpoint.inFlightIndex ?? checkpoint.currentGroupIndex;

  return {
    ...checkpoint,
    completedGroups: alreadyRecorded
      ? checkpoint.completedGroups
      : [
          ...checkpoint.completedGroups,
          {
            groupId,
            groupName: '',
            success: false,
            error: INTERRUPTED_GROUP_ERROR,
            timestamp: Date.now(),
          },
        ],
    currentGroupIndex: Math.max(checkpoint.currentGroupIndex, inFlightIndex + 1),
    inFlightGroupId: undefined,
    inFlightIndex: undefined,
    updatedAt: Date.now(),
  };
}

async function loadJobGroups(share: ScheduledShare): Promise<Group[]> {
  if (share.settings.mode !== 'share_original') {
    throw new Error('Post as me mode is not supported yet');
  }

  // The share sheet sends the exact groups it was told to share; only fall back to
  // a saved list when no explicit selection was sent.
  let groups: Group[];
  if (share.groupIds?.length) {
    const allGroups = await getGroups();
    const selected = share.groupIds.map(id => allGroups[id]);
    if (selected.some(group => !group)) {
      throw new Error('One or more selected groups no longer exist');
    }
    groups = selected.filter((group): group is Group => Boolean(group));
  } else {
    groups = await getGroupsForList(share.groupListId);
  }

  if (!groups.length) throw new Error('No Facebook groups selected');
  if (groups.some(group => group.platform !== 'facebook')) {
    throw new Error('Only Facebook groups can be shared from a Facebook post');
  }
  return groups;
}

function resumeJobState(state: ShareJobState | undefined, scheduledAt: number): ShareJobState {
  if (state) {
    if (state.status === 'queued') return transition(state, { type: 'alarm-tick' });
    if (state.status === 'opening' || state.status === 'selecting-group') return state;
  }
  // Anything else (or nothing) means no group is safely in progress: start clean.
  return transition(createInitialState(scheduledAt), { type: 'alarm-tick' });
}

function buildProgress(
  groups: Group[],
  completedGroups: GroupResult[],
  errors: ShareProgress['errors'],
  startedAt: number
): ShareProgress {
  return {
    totalGroups: groups.length,
    completedGroups: completedGroups.length,
    successfulGroups: completedGroups.filter(result => result.success).length,
    failedGroups: completedGroups.filter(result => !result.success).length,
    errors,
    startedAt,
  };
}

function completionMessage(progress: ShareProgress): string | undefined {
  if (!progress.failedGroups) return undefined;
  return `Posted to ${progress.successfulGroups} of ${progress.totalGroups} groups; ${progress.failedGroups} skipped or failed.`;
}

async function persistProgress(
  share: ScheduledShare,
  status: ShareJobStatus,
  progress: ShareProgress,
  nextRunAt?: number
): Promise<void> {
  await set('scheduledShares', { ...share, status, progress, nextRunAt }, share.id);
  broadcastProgress(share.id, progress);
}

function broadcastProgress(shareId: string, progress: ShareProgress): void {
  chrome.runtime.sendMessage({ type: 'SHARE_PROGRESS', shareId, progress });
}

async function checkpoint(
  shareId: string,
  jobState: ShareJobState,
  completedGroups: GroupResult[],
  currentGroupIndex: number,
  extra: { inFlightGroupId?: string; inFlightIndex?: number; nextRunAt?: number } = {}
): Promise<void> {
  const checkpoint: JobCheckpoint = {
    shareId,
    jobState,
    completedGroups,
    currentGroupIndex,
    inFlightGroupId: extra.inFlightGroupId,
    inFlightIndex: extra.inFlightIndex,
    nextRunAt: extra.nextRunAt,
    updatedAt: Date.now(),
  };
  await setJobCheckpoint(checkpoint);
}

async function finishJob(
  share: ScheduledShare,
  status: Extract<ShareJobStatus, 'completed' | 'failed' | 'interrupted'>,
  progress: ShareProgress,
  notifyStatus: NotificationStatus,
  message?: string
): Promise<void> {
  await persistProgress(share, status, progress);
  // Terminal state: the checkpoint has served its purpose.
  await deleteJobCheckpoint(share.id);
  await notifyUser(share.id, notifyStatus, progress.totalGroups, message);
}

/**
 * Process at most one group for this share. Every exit path persists enough state for
 * the next alarm tick (or a fresh service worker) to continue exactly where it stopped.
 */
export async function executeShareJob(shareId: string): Promise<void> {
  const share = await get<ScheduledShare>('scheduledShares', shareId);
  // 'running' is accepted so a recovered orphaned job can resume.
  if (!share || (share.status !== 'pending' && share.status !== 'running')) return;

  markRunnerLive(shareId);

  let groups: Group[] = [];
  try {
    groups = await loadJobGroups(share);
    const settings = share.settings;
    const existingCheckpoint = await get<JobCheckpoint>('jobCheckpoints', shareId);

    const completedGroups: GroupResult[] = existingCheckpoint
      ? [...existingCheckpoint.completedGroups]
      : [];
    const attempted = new Set(completedGroups.map(result => result.groupId));
    let cursor = existingCheckpoint?.currentGroupIndex ?? 0;

    if (existingCheckpoint?.inFlightGroupId) {
      const inFlightIndex = existingCheckpoint.inFlightIndex ?? cursor;
      const inFlightGroup =
        groups[inFlightIndex] ??
        groups.find(group => group.id === existingCheckpoint.inFlightGroupId);
      if (!attempted.has(existingCheckpoint.inFlightGroupId)) {
        completedGroups.push({
          groupId: existingCheckpoint.inFlightGroupId,
          groupName: inFlightGroup?.name ?? '',
          success: false,
          error: INTERRUPTED_GROUP_ERROR,
          timestamp: Date.now(),
        });
        attempted.add(existingCheckpoint.inFlightGroupId);
      }
      cursor = Math.max(cursor, inFlightIndex + 1);
    }

    let jobState: ShareJobState = resumeJobState(existingCheckpoint?.jobState, share.scheduledAt);
    const errors: ShareProgress['errors'] = completedGroups
      .filter(result => !result.success)
      .map(result => ({
        groupId: result.groupId,
        groupName: result.groupName,
        error: result.error || 'Unknown error',
        timestamp: result.timestamp,
        retryable: false,
      }));
    const startedAt = share.progress?.startedAt ?? Date.now();
    const progress = buildProgress(groups, completedGroups, errors, startedAt);

    if (existingCheckpoint) {
      logger.info('background', 'Resuming job from checkpoint', { shareId, cursor });
    }

    // Overnight pause: never keep the worker alive waiting, just schedule the resume.
    if (isOvernightPause(settings)) {
      const resumeAt = getOvernightPauseEndTime(settings)?.getTime();
      if (resumeAt && resumeAt > Date.now()) {
        await persistProgress(share, 'running', progress, resumeAt);
        await checkpoint(shareId, jobState, completedGroups, cursor, { nextRunAt: resumeAt });
        logger.info('background', 'Overnight pause - resuming later', { shareId, resumeAt });
        return;
      }
    }

    let index = -1;
    for (let i = cursor; i < groups.length; i++) {
      const candidate = groups[i];
      if (candidate && !attempted.has(candidate.id)) {
        index = i;
        break;
      }
    }

    if (index === -1) {
      await finishJob(share, 'completed', progress, 'completed', completionMessage(progress));
      return;
    }

    const group = groups[index];
    if (!group) return;

    const confirmBeforeShare = true;
    const maxPerDay = settings.maxPostsPerDay ?? 20;
    if ((await getDailyPosts()) >= maxPerDay) {
      errors.push({
        groupId: group.id,
        groupName: group.name,
        error: 'Daily post limit reached',
        timestamp: Date.now(),
        retryable: false,
      });
      await finishJob(
        share,
        'interrupted',
        buildProgress(groups, completedGroups, errors, startedAt),
        'interrupted',
        'Daily post limit reached'
      );
      return;
    }

    jobState = transition(jobState, {
      type: 'share-dialog-opened',
      payload: { groupId: group.id },
    });
    await persistProgress(share, 'running', {
      ...progress,
      currentGroupId: group.id,
      currentGroupName: group.name,
    });

    // Mark the group in flight *before* posting so a worker death mid-share is
    // never mistaken for "not attempted".
    await checkpoint(shareId, jobState, completedGroups, index, {
      inFlightGroupId: group.id,
      inFlightIndex: index,
    });

    let abortReason: 'anomaly' | null = null;
    let abortMessage: string | undefined;
    try {
      const groupSettings = settings.useSpintax
        ? { ...settings, caption: expandSpintax(parseSpintax(settings.caption)) }
        : settings;
      const result = await performShareInContentScript(
        share.postUrl,
        group.id,
        group.name,
        groupSettings,
        confirmBeforeShare
      );
      attempted.add(group.id);

      if (result.success) {
        await incrementDailyPosts(1);
        completedGroups.push({
          groupId: group.id,
          groupName: group.name,
          success: true,
          timestamp: Date.now(),
        });
        jobState = transition(jobState, {
          type: 'success',
          payload: { groupId: groups[index + 1]?.id },
        });
      } else {
        completedGroups.push({
          groupId: group.id,
          groupName: group.name,
          success: false,
          error: result.error,
          timestamp: Date.now(),
        });
        errors.push({
          groupId: group.id,
          groupName: group.name,
          error: result.error || 'Unknown error',
          timestamp: Date.now(),
          retryable: result.cancelled ? false : !result.anomaly || result.anomaly.recoverable,
        });

        if (result.anomaly && !result.anomaly.recoverable) {
          abortReason = 'anomaly';
          abortMessage = result.error;
          jobState = transition(jobState, {
            type: 'anomaly-detected',
            payload: { reason: result.anomaly.type as FailureReason },
          });
        } else {
          jobState = transition(jobState, {
            type: 'success',
            payload: { groupId: groups[index + 1]?.id },
          });
        }
      }
    } catch (error) {
      attempted.add(group.id);
      const errorMsg = error instanceof Error ? error.message : 'Unknown error';
      completedGroups.push({
        groupId: group.id,
        groupName: group.name,
        success: false,
        error: errorMsg,
        timestamp: Date.now(),
      });
      errors.push({
        groupId: group.id,
        groupName: group.name,
        error: errorMsg,
        timestamp: Date.now(),
        retryable: true,
      });
      jobState = transition(jobState, {
        type: 'success',
        payload: { groupId: groups[index + 1]?.id },
      });
    }

    // Checkpoint after the group (this also clears the in-flight marker).
    await checkpoint(shareId, jobState, completedGroups, index + 1);

    const nextProgress = buildProgress(groups, completedGroups, errors, startedAt);

    if (abortReason) {
      // A CAPTCHA/checkpoint must stop the job: never 'completed' for an aborted run.
      await finishJob(share, 'failed', nextProgress, 'failed', abortMessage);
      return;
    }

    const moreGroups = groups.some((candidate, i) => i > index && !attempted.has(candidate.id));
    if (moreGroups) {
      const nextRunAt = Date.now() + calculateDelay(settings);
      await persistProgress(share, 'running', nextProgress, nextRunAt);
      await checkpoint(shareId, jobState, completedGroups, index + 1, { nextRunAt });
      return;
    }

    await finishJob(share, 'completed', nextProgress, 'completed', completionMessage(nextProgress));
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';
    logger.error('background', 'Job execution failed', { shareId, error: errorMsg });

    const startedAt = share.progress?.startedAt ?? Date.now();
    await persistProgress(share, 'failed', {
      totalGroups: groups.length || (share.groupIds?.length ?? 0),
      completedGroups: 0,
      successfulGroups: 0,
      failedGroups: 0,
      errors: [
        {
          groupId: '',
          groupName: '',
          error: errorMsg,
          timestamp: Date.now(),
          retryable: false,
        },
      ],
      startedAt,
    });
    await deleteJobCheckpoint(shareId);
    await notifyUser(shareId, 'failed', groups.length || (share.groupIds?.length ?? 0));
  } finally {
    markRunnerDead(shareId);
  }
}

function progressFromResults(share: ScheduledShare, results: GroupResult[]): ShareProgress {
  return {
    totalGroups: share.groupIds?.length ?? results.length,
    completedGroups: results.length,
    successfulGroups: results.filter(result => result.success).length,
    failedGroups: results.filter(result => !result.success).length,
    errors: results.map(result => ({
      groupId: result.groupId,
      groupName: result.groupName,
      error: result.error || 'Unknown',
      timestamp: result.timestamp,
      retryable: false,
    })),
    startedAt: share.progress?.startedAt ?? Date.now(),
  };
}

/**
 * Bring every persisted job back to a coherent state after a service-worker restart.
 * Runs from the 1-minute alarm, so a share stuck in 'running' with no live runner is
 * resumed (or interrupted) instead of staying 'running' forever.
 */
export async function recoverJobs(): Promise<void> {
  const checkpoints = await getAll<JobCheckpoint>('jobCheckpoints');
  const shares = await getAll<ScheduledShare>('scheduledShares');
  const now = Date.now();

  // Orphaned 'running' shares (worker died, or a previous run threw before finishing).
  for (const share of Object.values(shares)) {
    if (share.status !== 'running' || liveRunners.has(share.id)) continue;
    // A between-group wait is a normal 'running' share with a future nextRunAt.
    if ((share.nextRunAt ?? 0) > now) continue;

    const checkpoint = checkpoints[share.id];
    if (!checkpoint) {
      await set('scheduledShares', { ...share, status: 'interrupted' }, share.id);
      continue;
    }

    const recovered = recordInterruptedInFlight(checkpoint);
    await setJobCheckpoint(recovered);
    // Resumable: the next tick skips every group already attempted.
    await set(
      'scheduledShares',
      { ...share, status: 'pending', scheduledAt: Date.now() },
      share.id
    );
    logger.info('background', 'Recovered orphaned running share', { shareId: share.id });
  }

  for (const checkpoint of Object.values(checkpoints)) {
    if (liveRunners.has(checkpoint.shareId)) continue;

    const share = await get<ScheduledShare>('scheduledShares', checkpoint.shareId);
    if (!share) {
      await deleteJobCheckpoint(checkpoint.shareId);
      continue;
    }

    switch (checkpoint.jobState.status) {
      case 'done':
        await set('scheduledShares', { ...share, status: 'completed' }, checkpoint.shareId);
        await deleteJobCheckpoint(checkpoint.shareId);
        break;

      case 'failed':
        await set(
          'scheduledShares',
          {
            ...share,
            status: 'failed',
            progress: progressFromResults(share, checkpoint.completedGroups),
          },
          checkpoint.shareId
        );
        await deleteJobCheckpoint(checkpoint.shareId);
        break;

      case 'interrupted':
        await set(
          'scheduledShares',
          { ...share, status: 'interrupted', checkpoint },
          checkpoint.shareId
        );
        await deleteJobCheckpoint(checkpoint.shareId);
        break;

      default: {
        // queued / opening / selecting-group / captioning / posting / verifying
        const recovered = recordInterruptedInFlight(checkpoint);
        await setJobCheckpoint(recovered);
        if (share.status === 'pending' || share.status === 'running') {
          await set(
            'scheduledShares',
            { ...share, status: 'pending', scheduledAt: Date.now() },
            checkpoint.shareId
          );
        }
        break;
      }
    }
  }
}
