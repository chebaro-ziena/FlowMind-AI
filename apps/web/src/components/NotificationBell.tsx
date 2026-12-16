'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Notification,
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '@/lib/api';
import { useRealtime } from '@/lib/use-realtime';

/**
 * Minimal bell + dropdown list: unread-count badge, list, click-to-mark-read.
 * REST is the source of truth for initial load and on reconnect (no
 * assumption that missed events were delivered); the WebSocket only pushes
 * incremental updates while connected.
 */
export function NotificationBell({
  accessToken,
  organizationId,
}: {
  accessToken: string | null;
  organizationId: string;
}) {
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<Notification[]>([]);

  const refresh = useCallback(async () => {
    if (!accessToken || !organizationId) return;
    const [{ count }, page] = await Promise.all([
      getUnreadNotificationCount(accessToken, organizationId),
      listNotifications(accessToken, organizationId, { limit: 20 }),
    ]);
    setUnreadCount(count);
    setItems(page.items);
  }, [accessToken, organizationId]);

  useEffect(() => {
    refresh().catch(() => undefined);
  }, [refresh]);

  useRealtime(accessToken, (event) => {
    if (event.organizationId !== organizationId) return;
    const notificationTypes = new Set([
      'APPROVAL_REQUIRED',
      'APPROVAL_APPROVED',
      'APPROVAL_REJECTED',
      'APPROVAL_EXPIRED',
      'APPROVAL_CANCELLED',
      'WORKFLOW_STARTED',
      'WORKFLOW_WAITING',
      'WORKFLOW_COMPLETED',
      'WORKFLOW_FAILED',
      'WORKFLOW_CANCELLED',
    ]);
    if (notificationTypes.has(event.type)) {
      refresh().catch(() => undefined);
    }
  });

  const handleMarkRead = async (id: string) => {
    if (!accessToken) return;
    await markNotificationRead(accessToken, organizationId, id);
    await refresh();
  };

  const handleMarkAllRead = async () => {
    if (!accessToken) return;
    await markAllNotificationsRead(accessToken, organizationId);
    await refresh();
  };

  if (!accessToken || !organizationId) return null;

  return (
    <div className="relative inline-block">
      <button
        className="relative border px-2 py-1 text-sm"
        onClick={() => setOpen((v) => !v)}
        aria-label="Notifications"
      >
        Bell
        {unreadCount > 0 && (
          <span className="absolute -right-2 -top-2 rounded-full bg-red-600 px-1.5 text-xs text-white">
            {unreadCount}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 z-10 mt-1 w-80 max-h-96 overflow-auto border bg-white shadow">
          <div className="flex items-center justify-between border-b p-2 text-xs">
            <span className="font-semibold">Notifications</span>
            <button className="underline" onClick={handleMarkAllRead}>
              Mark all read
            </button>
          </div>
          <ul className="divide-y text-xs">
            {items.map((n) => (
              <li
                key={n.id}
                className={`cursor-pointer p-2 ${n.readAt ? 'text-gray-500' : 'bg-blue-50 font-medium'}`}
                onClick={() => handleMarkRead(n.id)}
              >
                <p>{n.title}</p>
                <p className="text-gray-500">{n.message}</p>
                <p className="text-gray-400">{new Date(n.createdAt).toLocaleString()}</p>
              </li>
            ))}
            {items.length === 0 && <li className="p-2 text-gray-500">No notifications.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
