/**
 * Notifications
 * Desktop notifications and sound alerts
 * Note: Sound notifications disabled in MV3 service worker (no window/AudioContext).
 * Sound setting maps to silent: !soundNotifications on chrome.notifications.create.
 */

import { logger } from '../shared/logger';
import { getUserSettings } from '../shared/storage';

type NotificationStatus = 'completed' | 'failed' | 'progress' | 'interrupted';

export async function notifyUser(
  shareId: string,
  status: NotificationStatus,
  totalGroups: number,
  message?: string
): Promise<void> {
  const userSettings = await getUserSettings();

  if (userSettings.desktopNotifications) {
    await showDesktopNotification(shareId, status, totalGroups, message);
  }

  // Sound notifications not available in MV3 service worker (no window/AudioContext).
  // The soundNotifications setting maps to silent: !soundNotifications on the notification.
}

async function showDesktopNotification(
  shareId: string,
  status: NotificationStatus,
  totalGroups: number,
  customMessage?: string
): Promise<void> {
  let title = '';
  let notificationMessage = '';

  switch (status) {
    case 'completed':
      title = 'Share Completed';
      notificationMessage = customMessage || `Successfully shared to ${totalGroups} groups`;
      break;
    case 'failed':
      title = 'Share Failed';
      notificationMessage = customMessage || `Failed to share. Check extension for details.`;
      break;
    case 'interrupted':
      title = 'Share Interrupted';
      notificationMessage = customMessage || `Share was interrupted. Check extension for details.`;
      break;
    case 'progress':
      title = 'Sharing in Progress';
      notificationMessage = customMessage || `Sharing to groups...`;
      break;
  }

  const userSettings = await getUserSettings();

  try {
    await chrome.notifications.create(`fgp-${shareId}-${status}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title,
      message: notificationMessage,
      priority: status === 'failed' ? 2 : 1,
      requireInteraction: status === 'failed',
      silent: !userSettings.soundNotifications,
    });
  } catch (error) {
    logger.warn('background', 'Failed to create notification', { error });
  }
}
