import { formatSyncEventText, type SyncEvent } from './types';

export function isNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isNotificationSupported()) return 'unsupported';
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (!isNotificationSupported()) return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * Displays a local browser notification for remote room updates.
 * Strictly ignores changes originated by the current client tab.
 */
export function notifyRemoteEvent(
  event: SyncEvent,
  listTitle: string,
  localClientId: string,
  enabled: boolean,
): boolean {
  if (!enabled) return false;
  if (event.clientId && event.clientId === localClientId) return false;
  if (!isNotificationSupported() || Notification.permission !== 'granted') return false;

  try {
    new Notification(listTitle || 'TeamList', {
      body: formatSyncEventText(event),
      icon: './icons/icon-192.png',
      tag: `teamlist-${event.id}`,
    });
    return true;
  } catch {
    return false;
  }
}
