/**
 * Background Scheduler
 * Alarm-based scheduling for share jobs with overnight pause and daily limits
 */

import { logger } from '../shared/logger';
import type { ScheduledShare, ShareSettings } from '../shared/types';
import { getAll, get, set } from '../shared/storage';
import { calculateDelay } from './utils';
import { executeShareJob, isRunnerLive, recoverJobs } from './job-runner';
import { ALARM_NAME, ALARM_PERIOD_MINUTES } from '../shared/constants';

export async function setupAlarms(): Promise<void> {
  await chrome.alarms.clear(ALARM_NAME);
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: ALARM_PERIOD_MINUTES });
  logger.info('background', 'Scheduler alarm created', { periodMinutes: ALARM_PERIOD_MINUTES });
}

export async function processScheduledShares(): Promise<void> {
  // Recover any share stuck in 'running' after a service-worker restart first.
  await recoverJobs();
  const now = Date.now();
  const scheduled = await getAll<ScheduledShare>('scheduledShares');
  // Jobs advance one group per tick: a running job is due when its persisted
  // nextRunAt has passed (the delay and overnight pause never block the worker).
  const due = Object.values(scheduled).filter(share => {
    if (isRunnerLive(share.id)) return false;
    if (share.status === 'pending') return share.scheduledAt <= now;
    if (share.status === 'running') return (share.nextRunAt ?? 0) <= now;
    return false;
  });

  if (due.length === 0) return;

  logger.info('background', 'Processing scheduled shares', { count: due.length });

  for (const share of due) {
    try {
      await executeShareJob(share.id);
    } catch (error) {
      logger.error('background', 'Share job failed', { shareId: share.id, error });
    }
  }
}

export async function scheduleShareJob(share: ScheduledShare): Promise<void> {
  await set('scheduledShares', share, share.id);

  const alarm = await chrome.alarms.get(ALARM_NAME);
  if (!alarm) {
    await setupAlarms();
  }

  logger.info('background', 'Share job scheduled', {
    shareId: share.id,
    scheduledAt: share.scheduledAt,
  });
}

export async function cancelShareJob(shareId: string): Promise<boolean> {
  const share = await get<ScheduledShare>('scheduledShares', shareId);
  if (share && share.status === 'pending') {
    await set('scheduledShares', { ...share, status: 'cancelled' }, shareId);
    logger.info('background', 'Share job cancelled', { shareId });
    return true;
  }
  return false;
}

export async function getNextRunTime(): Promise<number | null> {
  const scheduled = await getAll<ScheduledShare>('scheduledShares');
  const pending = Object.values(scheduled).filter(s => s.status === 'pending');
  if (pending.length === 0) return null;

  return Math.min(...pending.map(s => s.scheduledAt));
}

export function calculateNextDelay(settings: ShareSettings, isLastGroup: boolean): number {
  if (isLastGroup) return 0;
  return calculateDelay(settings);
}
