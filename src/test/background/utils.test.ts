import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getOvernightPauseEndTime, isOvernightPause, parseTimeStr } from '../../background/utils';
import { DEFAULT_SHARE_SETTINGS } from '../../shared/constants';
import type { ShareSettings } from '../../shared/types';

function settings(overrides: Partial<ShareSettings> = {}): ShareSettings {
  return { ...DEFAULT_SHARE_SETTINGS, ...overrides };
}

function at(hour: number, minute = 0): void {
  vi.setSystemTime(new Date(2026, 0, 15, hour, minute, 0, 0));
}

describe('overnight pause', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('parses HH:MM and rejects bad input', () => {
    expect(parseTimeStr('22:00')).toBe(22 * 60);
    expect(parseTimeStr('07:30')).toBe(7 * 60 + 30);
    expect(parseTimeStr('24:00')).toBeNull();
    expect(parseTimeStr('7:5')).toBeNull();
    expect(parseTimeStr('nope')).toBeNull();
  });

  it('pauses inside a window that wraps past midnight', () => {
    const config = { overnightStart: '22:00', overnightEnd: '07:00' };
    at(23, 30);
    expect(isOvernightPause(settings(config))).toBe(true);
    at(3, 0);
    expect(isOvernightPause(settings(config))).toBe(true);
    at(12, 0);
    expect(isOvernightPause(settings(config))).toBe(false);
  });

  it('handles a same-day window', () => {
    const config = { overnightStart: '09:00', overnightEnd: '17:00' };
    at(10, 0);
    expect(isOvernightPause(settings(config))).toBe(true);
    at(18, 0);
    expect(isOvernightPause(settings(config))).toBe(false);
  });

  it('does not pause forever when start equals end', () => {
    at(22, 30);
    expect(isOvernightPause(settings({ overnightStart: '22:00', overnightEnd: '22:00' }))).toBe(
      false
    );
  });

  it('does not pause on invalid or disabled schedules', () => {
    at(23, 0);
    expect(isOvernightPause(settings({ overnightStart: 'nope', overnightEnd: '07:00' }))).toBe(
      false
    );
    expect(isOvernightPause(settings({ overnightPause: false }))).toBe(false);
  });

  it('returns the next pause end time in local time', () => {
    at(23, 30);
    const end = getOvernightPauseEndTime(
      settings({ overnightStart: '22:00', overnightEnd: '07:00' })
    );
    expect(end?.getHours()).toBe(7);
    expect(end?.getMinutes()).toBe(0);
    expect(end?.getDate()).toBe(16);
    expect(end?.getMonth()).toBe(0);
  });

  it('returns null for an invalid end time', () => {
    expect(getOvernightPauseEndTime(settings({ overnightEnd: 'bad' }))).toBeNull();
  });
});
