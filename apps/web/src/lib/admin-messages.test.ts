import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sendAdminMessage: vi.fn(),
}));

vi.mock("@osquest/db", () => mocks);

import type { AdminMessageRecord } from "@osquest/db";
import {
  ADMIN_MESSAGES_MAX_BODY_BYTES,
  type AdminMessageRequestInput,
  executeAdminMessageAction,
  parseAdminMessageAction,
  readAdminMessageJsonBody,
  toAdminMessageSummary,
  validateAdminMessageMutation,
} from "./admin-messages";

const ACTOR_ID = "22222222-2222-4222-8222-222222222222";
const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-21T12:00:00.000Z");
const SITE = "https://osquest.example";

function messageRecord(overrides: Partial<AdminMessageRecord> = {}): AdminMessageRecord {
  return {
    id: MESSAGE_ID,
    audience: "all",
    body: "A friendly update for everyone.",
    senderLogin: "octocat",
    targetLogin: null,
    createdAt: NOW,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.sendAdminMessage.mockReset();
});

describe("validateAdminMessageMutation", () => {
  const base: AdminMessageRequestInput = {
    method: "POST",
    requestUrl: `${SITE}/api/admin/messages`,
    siteUrl: SITE,
    origin: SITE,
    host: "osquest.example",
    secFetchSite: "same-origin",
    contentType: "application/json",
  };

  it("accepts same-origin JSON POST and rejects other methods/origins/types", () => {
    expect(validateAdminMessageMutation(base)).toEqual({ ok: true });
    expect(validateAdminMessageMutation({ ...base, method: "GET" })).toMatchObject({
      ok: false,
      status: 405,
      error: "method_not_allowed",
    });
    expect(validateAdminMessageMutation({ ...base, origin: "https://evil.example" })).toMatchObject(
      { ok: false, status: 403, error: "invalid_origin" },
    );
    expect(validateAdminMessageMutation({ ...base, secFetchSite: "cross-site" })).toMatchObject({
      ok: false,
      status: 403,
      error: "cross_site_request",
    });
    expect(validateAdminMessageMutation({ ...base, contentType: "text/plain" })).toMatchObject({
      ok: false,
      status: 415,
      error: "invalid_content_type",
    });
  });
});

describe("readAdminMessageJsonBody", () => {
  it("parses bounded JSON and rejects malformed or oversized payloads", async () => {
    const ok = new Request(`${SITE}/api/admin/messages`, {
      method: "POST",
      body: JSON.stringify({ audience: "all", body: "hello" }),
    });
    expect(await readAdminMessageJsonBody(ok)).toEqual({
      ok: true,
      value: { audience: "all", body: "hello" },
    });

    const broken = new Request(`${SITE}/api/admin/messages`, { method: "POST", body: "{bad" });
    expect(await readAdminMessageJsonBody(broken)).toEqual({
      ok: false,
      status: 400,
      error: "invalid_json",
    });

    const huge = new Request(`${SITE}/api/admin/messages`, {
      method: "POST",
      headers: { "content-length": String(ADMIN_MESSAGES_MAX_BODY_BYTES + 1) },
      body: "{}",
    });
    expect(await readAdminMessageJsonBody(huge)).toEqual({
      ok: false,
      status: 413,
      error: "payload_too_large",
    });
  });
});

describe("parseAdminMessageAction", () => {
  it("accepts a broadcast and trims the message", () => {
    expect(parseAdminMessageAction({ audience: "all", body: "  Hello members  " })).toEqual({
      ok: true,
      action: { audience: "all", body: "Hello members" },
    });
  });

  it("accepts a direct message and trims the target GitHub login", () => {
    expect(
      parseAdminMessageAction({
        audience: "user",
        targetLogin: "  Octo-Cat  ",
        body: "Thanks for contributing.",
      }),
    ).toEqual({
      ok: true,
      action: { audience: "user", targetLogin: "Octo-Cat", body: "Thanks for contributing." },
    });
  });

  it("requires a valid target login for direct messages", () => {
    for (const targetLogin of [
      undefined,
      "",
      "   ",
      "bad login",
      "-starts-with-dash",
      "a".repeat(40),
    ]) {
      const parsed = parseAdminMessageAction({
        audience: "user",
        ...(targetLogin !== undefined ? { targetLogin } : {}),
        body: "A valid message body.",
      });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.fields).toContain("targetLogin");
        expect(parsed.message).toBeTruthy();
      }
    }
  });

  it("requires a 5-2000 character message body and rejects extra keys", () => {
    for (const body of [undefined, "hey", "   no   ", "x".repeat(2001)]) {
      const parsed = parseAdminMessageAction({
        audience: "all",
        ...(body !== undefined ? { body } : {}),
      });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.fields).toContain("body");
        expect(parsed.message).toBeTruthy();
      }
    }
    expect(
      parseAdminMessageAction({ audience: "all", body: "A valid message.", extra: true }),
    ).toMatchObject({ ok: false, fields: ["(root)"] });
    expect(parseAdminMessageAction(null)).toMatchObject({ ok: false, fields: ["(root)"] });
    expect(
      parseAdminMessageAction({ audience: "everyone", body: "A valid message." }),
    ).toMatchObject({ ok: false, fields: ["audience"] });
  });
});

describe("toAdminMessageSummary", () => {
  it("serializes the sent timestamp to ISO and keeps sender/target logins", () => {
    expect(
      toAdminMessageSummary(
        messageRecord({
          audience: "user",
          targetLogin: "octocat",
          senderLogin: "curator",
        }),
      ),
    ).toEqual({
      id: MESSAGE_ID,
      audience: "user",
      body: "A friendly update for everyone.",
      senderLogin: "curator",
      targetLogin: "octocat",
      createdAt: NOW.toISOString(),
    });
  });
});

describe("executeAdminMessageAction", () => {
  const base = {
    db: {} as never,
    actorId: ACTOR_ID,
    now: NOW,
  };

  it("maps a sent broadcast to 200 and passes the action to the db helper", async () => {
    mocks.sendAdminMessage.mockResolvedValue({
      kind: "sent",
      recipientCount: 12,
      message: messageRecord(),
    });
    const outcome = await executeAdminMessageAction({
      ...base,
      action: { audience: "all", body: "A friendly update for everyone." },
    });
    expect(mocks.sendAdminMessage).toHaveBeenCalledWith(base.db, {
      actorId: ACTOR_ID,
      audience: "all",
      body: "A friendly update for everyone.",
      now: NOW,
    });
    expect(outcome).toEqual({
      status: 200,
      body: {
        ok: true,
        kind: "sent",
        recipientCount: 12,
        message: {
          id: MESSAGE_ID,
          audience: "all",
          body: "A friendly update for everyone.",
          senderLogin: "octocat",
          targetLogin: null,
          createdAt: NOW.toISOString(),
        },
      },
    });
  });

  it("forwards targetLogin for direct messages", async () => {
    mocks.sendAdminMessage.mockResolvedValue({
      kind: "sent",
      recipientCount: 1,
      message: messageRecord({ audience: "user", targetLogin: "octocat" }),
    });
    await executeAdminMessageAction({
      ...base,
      action: { audience: "user", targetLogin: "octocat", body: "A friendly update for everyone." },
    });
    expect(mocks.sendAdminMessage).toHaveBeenCalledWith(base.db, {
      actorId: ACTOR_ID,
      audience: "user",
      targetLogin: "octocat",
      body: "A friendly update for everyone.",
      now: NOW,
    });
  });

  it("maps missing/forbidden actors and missing targets to 401/403/404", async () => {
    mocks.sendAdminMessage.mockResolvedValueOnce({ kind: "actor_not_found" });
    expect(
      await executeAdminMessageAction({
        ...base,
        action: { audience: "all", body: "A friendly update for everyone." },
      }),
    ).toMatchObject({ status: 401, body: { ok: false, error: "unauthenticated" } });

    mocks.sendAdminMessage.mockResolvedValueOnce({ kind: "actor_forbidden" });
    expect(
      await executeAdminMessageAction({
        ...base,
        action: { audience: "all", body: "A friendly update for everyone." },
      }),
    ).toMatchObject({ status: 403, body: { ok: false, error: "forbidden" } });

    mocks.sendAdminMessage.mockResolvedValueOnce({ kind: "target_not_found", login: "ghost" });
    const missing = await executeAdminMessageAction({
      ...base,
      action: { audience: "user", targetLogin: "ghost", body: "A friendly update for everyone." },
    });
    expect(missing).toEqual({
      status: 404,
      body: {
        ok: false,
        error: "target_not_found",
        message: "No active MUGEN member found with GitHub username @ghost.",
      },
    });
  });
});
