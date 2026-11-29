/**
 * Background Utilities
 * Shared utility functions for background scripts
 */

import type { ShareSettings } from '../shared/types';
import { SAFETY_LEVEL_DELAYS } from '../shared/constants';

export function calculateDelay(settings: ShareSettings): number {
  const baseDelay = settings.delayBetweenGroups ?? 60000;
  const safetyLevel = settings.safetyLevel ?? 'safe';
  const range = SAFETY_LEVEL_DELAYS[safetyLevel] ?? SAFETY_LEVEL_DELAYS.safe;
  const jitter = Math.random() * (range.max - range.min) + range.min;
  return baseDelay + jitter;
}

export function isOvernightPause(settings: ShareSettings): boolean {
  if (!settings.overnightPause || !settings.overnightStart || !settings.overnightEnd) return false;

  const startMinutes = parseTimeStr(settings.overnightStart);
  const endMinutes = parseTimeStr(settings.overnightEnd);
  if (startMinutes === null || endMinutes === null) return false;
  if (startMinutes === endMinutes) return false;

  const now = new Date();
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  if (startMinutes < endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  } else {
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }
}

export function getOvernightPauseEndTime(settings: ShareSettings): Date | null {
  if (!settings.overnightPause || !settings.overnightEnd) return null;

  const endMinutes = parseTimeStr(settings.overnightEnd);
  if (endMinutes === null) return null;

  const now = new Date();
  const endTime = new Date();
  endTime.setHours(Math.floor(endMinutes / 60), endMinutes % 60, 0, 0);

  if (endTime <= now) {
    endTime.setDate(endTime.getDate() + 1);
  }

  return endTime;
}

export async function waitForOvernightPauseEnd(settings: ShareSettings): Promise<void> {
  const endTime = getOvernightPauseEndTime(settings);
  if (!endTime) return;

  const waitMs = endTime.getTime() - Date.now();
  if (waitMs > 0) {
    await sleep(waitMs);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function parseTimeStr(timeStr: string): number | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(timeStr);
  if (!match?.[1] || !match[2]) return null;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

export function generateShareId(): string {
  const array = new Uint8Array(16);
  crypto.getRandomValues(array);
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const randomPart = Array.from(array, byte => chars[byte % chars.length]).join('');
  return `shr_${Date.now().toString(36)}_${randomPart}`;
}
