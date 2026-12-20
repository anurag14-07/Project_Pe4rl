"use client";

import { useCallback, useEffect, useState } from "react";
import type { NotificationMutation, NotificationView } from "@/lib/gamification";

const POLL_INTERVAL_MS = 60_000;

export interface NotificationToastsViewProps {
  readonly notifications: readonly NotificationView[];
  readonly pending: boolean;
  readonly onRead: (id: string) => void;
  readonly onReadAll: () => void;
}

/** Presentational toast stack, kept hook-free so it can be unit tested. */
export function NotificationToastsView({
  notifications,
  pending,
  onRead,
  onReadAll,
}: NotificationToastsViewProps) {
  if (notifications.length === 0) return null;
  return (
    <aside className="notification-toasts" aria-label="Notifications" aria-live="polite">
      <div className="notification-toast-stack">
        {notifications.map((notification) => (
          <article
            key={notification.id}
            className="notification-toast"
            data-kind={notification.kind}
          >
            <div className="notification-toast-body">
              <p className="notification-toast-title">{notification.title}</p>
              <p className="notification-toast-text">{notification.body}</p>
              {notification.href !== null ? (
                <a
                  className="notification-toast-link"
                  href={notification.href}
                  onClick={() => onRead(notification.id)}
                >
                  View
                </a>
              ) : null}
            </div>
            <button
              type="button"
              className="notification-toast-dismiss"
              onClick={() => onRead(notification.id)}
              disabled={pending}
              aria-label={`Mark "${notification.title}" as read`}
            >
              ×
            </button>
          </article>
        ))}
        <button
          type="button"
          className="btn notification-read-all"
          onClick={onReadAll}
          disabled={pending}
        >
          Mark all as read
        </button>
      </div>
    </aside>
  );
}

async function postNotificationMutation(body: NotificationMutation): Promise<Response | null> {
  try {
    return await fetch("/api/notifications", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
  } catch {
    return null;
  }
}

/**
 * Polls unread in-app notifications and shows lightweight toasts. Signed-out
 * visitors get 401 and polling stops; failures stay silent until the next poll.
 * Decorations and points can never be granted from the client, only marked read.
 */
export function NotificationToast() {
  const [notifications, setNotifications] = useState<NotificationView[]>([]);
  const [pending, setPending] = useState(false);
  const [enabled, setEnabled] = useState(true);

  const load = useCallback(async (signal?: AbortSignal): Promise<void> => {
    try {
      const response = await fetch("/api/notifications", {
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        ...(signal !== undefined ? { signal } : {}),
      });
      if (response.status === 401 || response.status === 403) {
        setEnabled(false);
        setNotifications([]);
        return;
      }
      if (!response.ok) return;
      const payload = (await response.json()) as {
        ok?: unknown;
        notifications?: unknown;
      };
      if (payload.ok === true && Array.isArray(payload.notifications)) {
        setNotifications(payload.notifications as NotificationView[]);
      }
    } catch {
      // Network and abort failures are retried by the next poll.
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void load(controller.signal);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_INTERVAL_MS);
    const handleFocus = (): void => {
      void load();
    };
    window.addEventListener("focus", handleFocus);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", handleFocus);
    };
  }, [enabled, load]);

  async function markRead(id: string): Promise<void> {
    if (pending) return;
    setPending(true);
    try {
      const response = await postNotificationMutation({ action: "read", id });
      if (response === null) return;
      if (response.status === 401 || response.status === 403) {
        setEnabled(false);
        setNotifications([]);
        return;
      }
      if (response.ok || response.status === 404) {
        setNotifications((current) => current.filter((item) => item.id !== id));
      }
    } finally {
      setPending(false);
    }
  }

  async function markAllRead(): Promise<void> {
    if (pending) return;
    setPending(true);
    try {
      const response = await postNotificationMutation({ action: "read_all" });
      if (response === null) return;
      if (response.status === 401 || response.status === 403) {
        setEnabled(false);
        setNotifications([]);
        return;
      }
      if (response.ok) setNotifications([]);
    } finally {
      setPending(false);
    }
  }

  return (
    <NotificationToastsView
      notifications={notifications}
      pending={pending}
      onRead={(id) => {
        void markRead(id);
      }}
      onReadAll={() => {
        void markAllRead();
      }}
    />
  );
}
