// F1 (private-chats audit): a DrizzleQueryError carries the BOUND VALUES of a
// failed query — a chat_message insert's text — in `.message` ("params: …"),
// `.params`, and its pg cause's `detail`. Neither the error store nor the
// container log may receive them, for ANY user.

import { describe, expect, it } from "vitest";
import type { Event } from "@sentry/nextjs";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { errForLog, scrubEvent, stripQueryParams } from "@/lib/sentry-scrub";

const CANARY = "canary-91ab-message-text";
const SQL = 'insert into "chat_message" ("id", "content") values ($1, $2)';

const PG_DETAIL = `Failing row contains (m1, ${CANARY}, null).`;

function drizzleError(): DrizzleQueryError {
  const cause = Object.assign(new Error('null value in column "seq" violates not-null constraint'), {
    code: "23502",
    severity: "ERROR",
    detail: PG_DETAIL,
  });
  return new DrizzleQueryError(SQL, ["m1", CANARY], cause);
}

describe("scrubEvent — Drizzle query errors", () => {
  it("leaves no bound value anywhere in the event", () => {
    const err = drizzleError();
    const event: Event = {
      message: `Failed to persist assistant turn: ${String(err)}`,
      exception: { values: [{ type: "DrizzleQueryError", value: err.message }] },
      extra: { query: err.query, params: err.params },
      contexts: { DrizzleQueryError: { query: err.query, params: err.params, cause: { severity: "ERROR", code: "23502", detail: PG_DETAIL } } },
      breadcrumbs: [
        { category: "console", message: `Failed to persist assistant turn: ${err.stack ?? ""}`, data: { arguments: ["x", { message: err.message, query: err.query, params: err.params }] } },
      ],
    };
    const scrubbed = scrubEvent(event);
    expect(JSON.stringify(scrubbed)).not.toContain(CANARY);
    // The SQL (placeholders only) survives — it is the useful part.
    expect(scrubbed.exception?.values?.[0]?.value).toContain(SQL);
  });

  it("strips the params tail from any text, and leaves other text alone", () => {
    expect(stripQueryParams(`Failed query: ${SQL}\nparams: m1,${CANARY}`)).toBe(`Failed query: ${SQL}\nparams: [redacted]`);
    expect(stripQueryParams("params: hello")).toBe("params: hello");
  });
});

describe("scrubEvent — Postgres error MESSAGES and request bodies", () => {
  const pgMessages = [
    `invalid input syntax for type uuid: "${CANARY}"`,
    `invalid input value for enum chat_role: "${CANARY} with "quotes" and (parens)\nand a second line"`,
    `duplicate key value violates unique constraint "chat_pkey" Key (content)=(${CANARY}) already exists.`,
    `new row violates check constraint "c" Failing row contains (m1, ${CANARY} (nested), null).`,
  ];

  it.each(pgMessages)("no value survives from: %s", (pgMessage) => {
    const err = new DrizzleQueryError(SQL, ["m1"], Object.assign(new Error(pgMessage), { code: "22P02", severity: "ERROR" }));
    const event: Event = {
      exception: {
        values: [
          { type: "DatabaseError", value: pgMessage },
          { type: "DrizzleQueryError", value: err.message },
        ],
      },
      breadcrumbs: [{ category: "console", message: `[chat] failed: ${pgMessage}` }],
      contexts: { cause: { severity: "ERROR", code: "22P02", message: pgMessage } },
    };
    expect(JSON.stringify(scrubEvent(event))).not.toContain(CANARY);
    expect(errForLog(err)).not.toContain(CANARY);
  });

  it("keeps identifiers (constraint names) in a pg message", () => {
    const event: Event = { exception: { values: [{ type: "DatabaseError", value: 'duplicate key value violates unique constraint "chat_pkey"' }] } };
    expect(scrubEvent(event).exception?.values?.[0]?.value).toContain('"chat_pkey"');
  });

  it("drops the incoming request body (Sentry's HTTP instrumentation captures it by default)", () => {
    const event: Event = { request: { method: "POST", url: "/api/chats/abc/messages", data: JSON.stringify({ message: CANARY }) } };
    const scrubbed = scrubEvent(event);
    expect(JSON.stringify(scrubbed)).not.toContain(CANARY);
    expect(scrubbed.request?.url).toBe("/api/chats/abc/messages");
  });
});

describe("errForLog", () => {
  it("renders class, SQLSTATE and the SQL, never the params or the pg detail", () => {
    const line = errForLog(drizzleError());
    expect(line).not.toContain(CANARY);
    expect(line).toContain("DrizzleQueryError");
    expect(line).toContain("[23502]");
    expect(line).toContain(SQL);
  });

  it("a bare pg error (not wrapped by Drizzle) has its quoted value redacted", () => {
    const pg = Object.assign(new Error(`invalid input syntax for type uuid: "${CANARY}"`), { code: "22P02", severity: "ERROR" });
    const line = errForLog(pg);
    expect(line).not.toContain(CANARY);
    expect(line).toContain("[22P02]");
  });

  it("never prints a non-Error value", () => {
    expect(errForLog(CANARY)).not.toContain(CANARY);
  });
});
