/**
 * Job Runner
 * Executes a single share job using the state machine with checkpointing
 */

import { logger } from '../shared/logger';
import type {
  ScheduledShare,
  ShareProgress,
  GroupResult,
  Group,
  JobCheckpoint,
  ShareJobState,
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
import { calculateDelay, isOvernightPause, sleep, waitForOvernightPauseEnd } from './utils';
import { performShareInContentScript } from './share-executor';
import { notifyUser } from './notifications';

const INTERRUPTED_GROUP_ERROR = 'Interrupted - may or may not have posted; check manually';

/** Why the loop stopped before every group was attempted. */
type AbortReason = 'daily-limit-reached' | 'anomaly';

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
  // The share sheet sends the exact groups it was told to share; only fall back to
  // a saved list when no explicit selection was sent.
  if (!share.groupIds?.length) return getGroupsForList(share.groupListId);
  const allGroups = await getGroups();
  return share.groupIds.map(id => allGroups[id]).filter((group): group is Group => Boolean(group));
}

function resumeJobState(state: ShareJobState | undefined, scheduledAt: number): ShareJobState {
  if (state) {
    if (state.status === 'queued') return transition(state, { type: 'alarm-tick' });
    if (state.status === 'opening' || state.status === 'selecting-group') return state;
  }
  // Anything else (or nothing) means no group is safely in progress: start clean.
  return transition(createInitialState(scheduledAt), { type: 'alarm-tick' });
}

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
    let startIndex = existingCheckpoint?.currentGroupIndex ?? 0;
    const attempted = new Set(completedGroups.map(result => result.groupId));

    if (existingCheckpoint?.inFlightGroupId) {
      const inFlightIndex = existingCheckpoint.inFlightIndex ?? startIndex;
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
      startIndex = Math.max(startIndex, inFlightIndex + 1);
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

    if (existingCheckpoint) {
      logger.info('background', 'Resuming job from checkpoint', { shareId, startIndex });
    }

    await set(
      'scheduledShares',
      {
        ...share,
        status: 'running',
        progress: createInitialProgress(groups.length, startedAt, completedGroups, errors),
      },
      shareId
    );

    const maxPerDay = settings.maxPostsPerDay ?? 20;
    let abortReason: AbortReason | null = null;
    let abortMessage: string | undefined;

    for (let i = startIndex; i < groups.length; i++) {
      const group = groups[i];
      if (!group) continue;
      // Already attempted (resume): never post twice.
      if (attempted.has(group.id)) continue;

      const dailyPosts = await getDailyPosts();
      if (dailyPosts >= maxPerDay) {
        abortReason = 'daily-limit-reached';
        abortMessage = 'Daily post limit reached';
        errors.push({
          groupId: group.id,
          groupName: group.name,
          error: abortMessage,
          timestamp: Date.now(),
          retryable: false,
        });
        jobState = transition(jobState, {
          type: 'anomaly-detected',
          payload: { reason: 'daily-limit-reached' as FailureReason },
        });
        break;
      }

      if (isOvernightPause(settings)) {
        await waitForOvernightPauseEnd(settings);
      }

      jobState = transition(jobState, {
        type: 'share-dialog-opened',
        payload: { groupId: group.id },
      });
      await updateProgress(shareId, { currentGroupId: group.id, currentGroupName: group.name });

      // Mark the group in flight *before* posting so a worker death mid-share is
      // never mistaken for "not attempted".
      await checkpoint(shareId, jobState, completedGroups, i, {
        inFlightGroupId: group.id,
        inFlightIndex: i,
      });

      let anomalyStop = false;
      try {
        const result = await performShareInContentScript(
          share.postUrl,
          group.id,
          group.name,
          settings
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
            retryable: !result.anomaly || result.anomaly.recoverable,
          });

          if (result.anomaly && !result.anomaly.recoverable) {
            abortReason = 'anomaly';
            abortMessage = result.error;
            anomalyStop = true;
            jobState = transition(jobState, {
              type: 'anomaly-detected',
              payload: { reason: result.anomaly.type as FailureReason },
            });
          }
        }

        if (!anomalyStop) {
          jobState = transition(jobState, {
            type: 'success',
            payload: { groupId: groups[i + 1]?.id },
          });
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
          payload: { groupId: groups[i + 1]?.id },
        });
      }

      // Checkpoint after each group (this also clears the in-flight marker).
      await checkpoint(shareId, jobState, completedGroups, i + 1);

      await updateProgress(shareId, {
        completedGroups: completedGroups.length,
        successfulGroups: completedGroups.filter(result => result.success).length,
        failedGroups: completedGroups.filter(result => !result.success).length,
        errors,
        currentGroupId: undefined,
        currentGroupName: undefined,
      });

      if (abortReason) break;

      if (i < groups.length - 1) {
        await sleep(calculateDelay(settings));
      }
    }

    const allAttempted = groups.every(group => attempted.has(group.id));
    // An aborted run is never "completed", even when the abort happened on the last
    // group. A daily limit pauses the job (resumable); an anomaly fails it.
    const status = abortReason
      ? abortReason === 'daily-limit-reached'
        ? 'interrupted'
        : 'failed'
      : 'completed';
    if (!abortReason && !allAttempted) {
      // Defensive: missing groups (deleted list entries) still finish the job.
      logger.warn('background', 'Job finished without attempting every group', { shareId });
    }

    const progress: ShareProgress = {
      totalGroups: groups.length,
      completedGroups: completedGroups.length,
      successfulGroups: completedGroups.filter(result => result.success).length,
      failedGroups: completedGroups.filter(result => !result.success).length,
      errors,
      startedAt,
    };

    await set('scheduledShares', { ...share, status, progress }, shareId);

    // Terminal state: the checkpoint has served its purpose.
    await deleteJobCheckpoint(shareId);
    await notifyUser(
      shareId,
      status === 'interrupted' ? 'interrupted' : status,
      groups.length,
      abortMessage
    );
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';
    logger.error('background', 'Job execution failed', { shareId, error: errorMsg });

    const startedAt = share.progress?.startedAt ?? Date.now();
    await set(
      'scheduledShares',
      {
        ...share,
        status: 'failed',
        progress: {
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
        },
      },
      shareId
    );

    await deleteJobCheckpoint(shareId);
    await notifyUser(shareId, 'failed', groups.length || (share.groupIds?.length ?? 0));
  } finally {
    markRunnerDead(shareId);
  }
}

function createInitialProgress(
  totalGroups: number,
  startedAt: number,
  completedGroups: GroupResult[],
  errors: ShareProgress['errors']
): ShareProgress {
  return {
    totalGroups,
    completedGroups: completedGroups.length,
    successfulGroups: completedGroups.filter(result => result.success).length,
    failedGroups: completedGroups.filter(result => !result.success).length,
    errors,
    startedAt,
  };
}

async function updateProgress(shareId: string, updates: Partial<ShareProgress>): Promise<void> {
  const share = await get<ScheduledShare>('scheduledShares', shareId);
  if (share && share.progress) {
    const newProgress: ShareProgress = { ...share.progress, ...updates };
    await set('scheduledShares', { ...share, progress: newProgress }, shareId);
    broadcastProgress(shareId, newProgress);
  }
}

function broadcastProgress(shareId: string, progress: ShareProgress): void {
  chrome.runtime.sendMessage({ type: 'SHARE_PROGRESS', shareId, progress });
}

async function checkpoint(
  shareId: string,
  jobState: ShareJobState,
  completedGroups: GroupResult[],
  currentGroupIndex: number,
  inFlight: { inFlightGroupId?: string; inFlightIndex?: number } = {}
): Promise<void> {
  const checkpoint: JobCheckpoint = {
    shareId,
    jobState,
    completedGroups,
    currentGroupIndex,
    inFlightGroupId: inFlight.inFlightGroupId,
    inFlightIndex: inFlight.inFlightIndex,
    updatedAt: Date.now(),
  };
  await setJobCheckpoint(checkpoint);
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

  // Orphaned 'running' shares (worker died, or a previous run threw before finishing).
  for (const share of Object.values(shares)) {
    if (share.status !== 'running' || liveRunners.has(share.id)) continue;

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
