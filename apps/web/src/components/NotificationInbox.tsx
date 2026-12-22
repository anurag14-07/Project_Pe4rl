"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { signOutOfOsQuest } from "@/app/login/actions";
import type { NotificationMutation, NotificationView } from "@/lib/gamification";

const POLL_INTERVAL_MS = 60_000;

export interface NotificationInboxViewer {
  readonly login: string;
  readonly avatarUrl: string | null;
}

export interface NotificationInboxPanelViewProps {
  readonly open: boolean;
  readonly viewer: NotificationInboxViewer;
  readonly notifications: readonly NotificationView[];
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onRead: (id: string) => void;
  readonly onReadAll: () => void;
}

/**
 * Presentational inbox panel, hook-free so it can be unit tested with
 * `renderToStaticMarkup`. Stays in the DOM (hidden attribute) so screen
 * readers and focus handling are predictable.
 */
export function NotificationInboxPanelView({
  open,
  viewer,
  notifications,
  pending,
  onClose,
  onRead,
  onReadAll,
}: NotificationInboxPanelViewProps) {
  return (
    <aside
      id="notification-inbox-panel"
      className="inbox-panel"
      aria-label="Notifications"
      hidden={!open}
    >
      <div className="inbox-panel-head">
        <div>
          <p className="inbox-panel-kicker mono">Inbox</p>
          <p className="inbox-panel-title">Notifications</p>
        </div>
        <button
          type="button"
          className="inbox-close"
          onClick={onClose}
          aria-label="Close notifications"
        >
          ×
        </button>
      </div>

      {notifications.length === 0 ? (
        <p className="inbox-empty">You’re all caught up. New EXP and review updates land here.</p>
      ) : (
        <ul className="inbox-list">
          {notifications.map((notification) => (
            <li key={notification.id} className="inbox-item" data-kind={notification.kind}>
              <div className="inbox-item-head">
                <p className="inbox-item-title">{notification.title}</p>
                <button
                  type="button"
                  className="inbox-item-dismiss"
                  onClick={() => onRead(notification.id)}
                  disabled={pending}
                  aria-label={`Mark "${notification.title}" as read`}
                >
                  ×
                </button>
              </div>
              <p className="inbox-item-body">{notification.body}</p>
              {notification.href !== null ? (
                <Link
                  className="inbox-item-link"
                  href={notification.href}
                  onClick={() => onRead(notification.id)}
                >
                  Open <span aria-hidden="true">→</span>
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {notifications.length > 0 ? (
        <button
          type="button"
          className="btn btn-small inbox-read-all"
          onClick={onReadAll}
          disabled={pending}
        >
          Mark all as read
        </button>
      ) : null}

      <div className="inbox-panel-foot">
        <Link className="inbox-profile-link" href={`/u/${encodeURIComponent(viewer.login)}`}>
          View profile
        </Link>
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn btn-small btn-ghost">
            Sign out
          </button>
        </form>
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

function AvatarMark({ viewer }: Readonly<{ viewer: NotificationInboxViewer }>) {
  if (viewer.avatarUrl !== null && viewer.avatarUrl.length > 0) {
    return (
      // biome-ignore lint/performance/noImgElement: GitHub avatar URLs are external and intentionally not optimized.
      <img
        className="inbox-avatar-img"
        src={viewer.avatarUrl}
        alt=""
        width={30}
        height={30}
        referrerPolicy="no-referrer"
      />
    );
  }
  return (
    <span className="inbox-avatar-fallback" aria-hidden="true">
      {viewer.login.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * Signed-in header avatar that opens the in-app notification inbox. Polls the
 * same-origin `/api/notifications` endpoint; read mutations can never award
 * EXP or decorations from the client. Unread state is shown as a dot.
 */
export function NotificationInbox({ viewer }: Readonly<{ viewer: NotificationInboxViewer }>) {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationView[]>([]);
  const [pending, setPending] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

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
      const payload = (await response.json()) as { ok?: unknown; notifications?: unknown };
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

  useEffect(() => {
    if (!open) return;
    const handlePointer = (event: PointerEvent): void => {
      const root = rootRef.current;
      if (root !== null && event.target instanceof Node && !root.contains(event.target)) {
        setOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointerdown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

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

  const unreadCount = notifications.length;

  return (
    <div className="inbox" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="inbox-trigger"
        aria-label={
          unreadCount > 0
            ? `Open notifications for ${viewer.login} (${unreadCount} unread)`
            : `Open notifications for ${viewer.login}`
        }
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls="notification-inbox-panel"
        onClick={() => setOpen((value) => !value)}
      >
        <AvatarMark viewer={viewer} />
        {unreadCount > 0 ? <span className="inbox-unread-dot" aria-hidden="true" /> : null}
      </button>
      <NotificationInboxPanelView
        open={open}
        viewer={viewer}
        notifications={notifications}
        pending={pending}
        onClose={() => setOpen(false)}
        onRead={(id) => {
          void markRead(id);
        }}
        onReadAll={() => {
          void markAllRead();
        }}
      />
    </div>
  );
}
