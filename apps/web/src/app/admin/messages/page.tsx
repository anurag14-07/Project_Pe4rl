import { listAdminMessages } from "@osquest/db";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { signInWithGitHub, signOutOfOsQuest } from "@/app/login/actions";
import { AdminMessagesForm } from "@/components/AdminMessagesForm";
import { AdminNav } from "@/components/AdminNav";
import { getAdminActor } from "@/lib/admin-auth";
import { getDb } from "@/lib/db";
import type { SearchParamsInput } from "@/lib/filters";
import { pageTitle } from "@/lib/site";
import { formatUtcDateTime } from "@/lib/submission-display";

export const metadata: Metadata = {
  title: pageTitle("Admin messages"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const MESSAGE_HISTORY_LIMIT = 20;
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

function firstValue(input: SearchParamsInput, key: string): string | undefined {
  const value = input[key];
  return Array.isArray(value) ? value[0] : value;
}

/** Accepts only a well-formed GitHub login so a URL cannot inject arbitrary text. */
function parseTargetLogin(input: SearchParamsInput): string | undefined {
  const raw = firstValue(input, "target")?.trim();
  return raw !== undefined && GITHUB_LOGIN_PATTERN.test(raw) ? raw : undefined;
}

function MessagesGate({
  title,
  lede,
  notice,
  children,
}: Readonly<{
  title: string;
  lede: string;
  notice?: string;
  children: ReactNode;
}>) {
  return (
    <div className="shell admin-gate admin-console">
      <p className="eyebrow">Admin messages</p>
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
      {notice !== undefined ? <div className="notice">{notice}</div> : null}
      {children}
    </div>
  );
}

export default async function AdminMessagesPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const access = await getAdminActor();

  if (access.kind === "unauthenticated") {
    return (
      <MessagesGate
        title="Messages"
        lede="Sign in with GitHub to send in-app messages to MUGEN members."
      >
        <form action={signInWithGitHub}>
          <input type="hidden" name="callbackUrl" value="/admin/messages" />
          <button type="submit" className="btn btn-primary">
            Sign in with GitHub
          </button>
        </form>
      </MessagesGate>
    );
  }

  if (access.kind === "forbidden") {
    return (
      <MessagesGate
        title="Messages"
        lede="Admin messages are limited to approved MUGEN administrators."
        notice="This GitHub account cannot send admin messages. If you believe this is a mistake, contact the site owner."
      >
        <form action={signOutOfOsQuest}>
          <button type="submit" className="btn">
            Sign out
          </button>
        </form>
      </MessagesGate>
    );
  }

  const messages = await listAdminMessages(getDb(), { limit: MESSAGE_HISTORY_LIMIT });
  const initialTargetLogin = parseTargetLogin(await searchParams);

  return (
    <div className="shell admin-console">
      <div className="admin-heading">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Messages</h1>
        </div>
        <form action={signOutOfOsQuest} className="admin-session">
          <span className="mono">Signed in as {access.actor.login}</span>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </div>

      <AdminNav current="messages" isAdmin />

      <p className="lede">
        Send an in-app message to every active member or one GitHub user. Messages arrive in the
        header notification inbox.
      </p>

      <section aria-labelledby="admin-message-compose-heading">
        <h2 id="admin-message-compose-heading">Send a message</h2>
        {initialTargetLogin !== undefined ? (
          <p className="admin-hint">
            Pre-filled as a direct message to @{initialTargetLogin} from the member directory.
          </p>
        ) : null}
        <AdminMessagesForm {...(initialTargetLogin !== undefined ? { initialTargetLogin } : {})} />
      </section>

      <section aria-labelledby="admin-message-history-heading">
        <h2 id="admin-message-history-heading">Recent messages</h2>
        {messages.length === 0 ? (
          <p className="empty-state">No admin messages have been sent yet.</p>
        ) : (
          <ul className="admin-list">
            {messages.map((message) => (
              <li key={message.id}>
                <article className="admin-card" aria-label="Sent admin message">
                  <div className="admin-card-header">
                    <h3>
                      {message.audience === "all"
                        ? "Everyone on MUGEN"
                        : `@${message.targetLogin ?? "unknown"}`}
                    </h3>
                    <span className="chip">
                      {message.audience === "all" ? "broadcast" : "direct message"}
                    </span>
                  </div>
                  <p className="submission-pitch">{message.body}</p>
                  <p className="admin-hint mono">
                    Sent by {message.senderLogin} · {formatUtcDateTime(message.createdAt)}
                  </p>
                </article>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
