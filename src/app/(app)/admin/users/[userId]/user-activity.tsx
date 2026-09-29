import Link from "next/link";
import {
  userChatRuns,
  userModels,
  userMidChatSwitches,
  userTopCharacters,
  userChatModels,
  type Range,
  rangeDays,
} from "@/lib/analytics/admin-analytics";
import { userBehavior, sessionize } from "@/lib/analytics/analytics-events";
import { MS_PER_DAY, displayNowMs } from "@/lib/now";
import { StatusBadge } from "@/components/ui/status-badge";
import { adminUserChatsUrl } from "@/lib/app-urls";
import {
  Card,
  StatCard,
  BarList,
  LineChart,
  fillDailySeries,
  fmtNum,
  fmtUsd,
  fmtDuration,
} from "../../analytics/charts";

const ALL_TIME: Range = { from: null, to: null };

/**
 * UTC, pinned and spelled out. Server component, so there is no hydration
 * mismatch to catch this (that is B1) — an omitted `timeZone` just silently
 * renders the CONTAINER's clock as if it were the reader's, and this one shows
 * a time of day, so the error is a whole UTC offset rather than a day boundary.
 * `timeZoneName: "short"` is what makes it honest; it costs four characters.
 * Same call as `fmtDate` on the detail page next door.
 */
function fmtWhen(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    });
  } catch {
    return "";
  }
}

/**
 * Per-user behavioral + content activity — answers the "how does THIS user
 * behave" questions on the detail page: visits, pages, jumps, resume-vs-new,
 * their initial model + mid-chat switches, chat-run durations, and sessionized
 * time-on-platform. All-time scope; kept to a few grouped cards so it informs
 * rather than overwhelms.
 */
export async function UserActivitySection({
  userId,
  userRef,
  createdAt,
}: {
  /** The uuid — every analytics read below keys on the PK. */
  userId: string;
  /** The ADMIN-surface ref (§10 A2) — what the links out are built from. */
  userRef: string;
  createdAt: Date;
}) {
  const [behavior, sessions, models, switches, runs, chars, chatModels] = await Promise.all([
    userBehavior(userId, ALL_TIME),
    sessionize(userId, ALL_TIME),
    userModels(userId),
    userMidChatSwitches(userId, ALL_TIME),
    userChatRuns(userId),
    userTopCharacters(userId, ALL_TIME),
    userChatModels(userId),
  ]);

  const memberDays = Math.max(0, Math.floor((displayNowMs() - new Date(createdAt).getTime()) / MS_PER_DAY));
  const resumePct =
    behavior.resumeCount + behavior.newCount > 0
      ? Math.round((behavior.resumeCount / (behavior.resumeCount + behavior.newCount)) * 100)
      : null;

  const noBehavior = !behavior.hasData && sessions.sessions === 0;

  return (
    <div className="space-y-4">
      {noBehavior && (
        <p className="rounded-lg border border-dashed bg-muted/20 px-4 py-3 text-sm text-muted-foreground">
          No behavioral events for this user yet (visits/pages accrue from here). Chat & model
          activity below is from the inference log.
        </p>
      )}

      {/* Visits & time on platform */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard label="Sessions" value={fmtNum(sessions.sessions)} />
        <StatCard label="Avg session" value={sessions.sessions ? fmtDuration(sessions.avgMs) : "—"} />
        <StatCard label="Total time" value={sessions.totalMs ? fmtDuration(sessions.totalMs) : "—"} />
        <StatCard label="Active days" value={fmtNum(sessions.activeDays)} />
        <StatCard label="On platform" value={`${memberDays}d`} sub="since joining" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Visits" subtitle="Page views per day (all time)">
          <LineChart points={fillDailySeries(behavior.visitsByDay.map((d) => ({ day: d.day, value: d.visits })), rangeDays(ALL_TIME))} />
        </Card>

        <Card title="Navigation & chats" subtitle="How they move around">
          <ul className="space-y-2 text-sm">
            <li className="flex justify-between"><span className="text-muted-foreground">Page views</span><span className="tabular-nums">{fmtNum(behavior.pageViews)}</span></li>
            <li className="flex justify-between"><span className="text-muted-foreground">Character opens</span><span className="tabular-nums">{behavior.characterOpens} <span className="text-xs text-muted-foreground/70">({behavior.distinctCharacters} distinct)</span></span></li>
            <li className="flex justify-between"><span className="text-muted-foreground">Chats started</span><span className="tabular-nums">{behavior.chatsStarted}</span></li>
            <li className="flex justify-between"><span className="text-muted-foreground">Resume vs new</span><span className="tabular-nums">{behavior.resumeCount} / {behavior.newCount}{resumePct != null ? <span className="ml-1 text-xs text-muted-foreground/70">({resumePct}% resumed)</span> : null}</span></li>
          </ul>
        </Card>

        <Card title="Top pages" subtitle="Most-visited routes">
          <BarList
            items={behavior.topPages.map((p) => ({ label: p.path, value: p.views }))}
            emptyLabel="No page views yet"
          />
        </Card>

        <Card title="Top characters" subtitle="Who they interact with most">
          <BarList
            items={chars.map((c) => ({ label: c.character, value: c.requests, note: `${fmtNum(c.tokens)} tok` }))}
            emptyLabel="No interactions yet"
          />
        </Card>

        <Card title="Models" subtitle={models.initial ? `Started on ${models.initial}` : "No inferences yet"}>
          <BarList
            items={models.models.map((m) => ({
              label: m.model,
              value: m.requests,
              display: fmtNum(m.requests),
              note: `${fmtNum(m.tokens)} tok · ${fmtUsd(m.costUsd)}`,
            }))}
            emptyLabel="No models used yet"
          />
          {switches.chatsWithSwitch > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">
              Switched model mid-chat in {switches.chatsWithSwitch} of {switches.totalChats} chats
              {switches.sample[0] ? ` (e.g. ${switches.sample[0].models.join(" → ")})` : ""}.
            </p>
          )}
        </Card>

        <Card title="Chat-run duration" subtitle={`${runs.count} chats with ≥2 messages`}>
          <BarList
            items={runs.buckets.map((b) => ({ label: b.label, value: b.count, display: `${b.count}` }))}
            emptyLabel="No chats yet"
          />
          {runs.count > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">
              avg {fmtDuration(runs.avgMs)} · median {fmtDuration(runs.medianMs)}
            </p>
          )}
        </Card>

        <Card
          title="Models by chat session"
          subtitle="Which model each chat ran on, and where it switched mid-session"
          className="lg:col-span-2"
        >
          {chatModels.length === 0 ? (
            <p className="text-sm text-muted-foreground">No model activity yet</p>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-card text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Chat</th>
                    <th className="py-2 pr-3 font-medium">Model(s) used</th>
                    <th className="py-2 text-right font-medium">Infs</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {chatModels.map((c) => (
                    <tr key={c.chatRef} className="align-top">
                      <td className="py-2 pr-3">
                        <Link
                          href={adminUserChatsUrl(userRef, c.chatRef)}
                          className="block truncate text-primary hover:underline"
                          title="Open this chat"
                        >
                          {c.character}
                        </Link>
                      </td>
                      <td className="py-2 pr-3">
                        <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
                          {c.timeline.map((t, i) => (
                            <span key={i} className="inline-flex items-center gap-1">
                              {i > 0 && <span className="text-muted-foreground/60">→</span>}
                              <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{t.model}</span>
                              <span
                                className="text-[10px] text-muted-foreground/70"
                                title={i === 0 ? "first used" : "switched at"}
                              >
                                {fmtWhen(t.atMs)}
                              </span>
                            </span>
                          ))}
                          {c.switched && (
                            <StatusBadge variant="warning" size="xs" className="ml-1">
                              switched
                            </StatusBadge>
                          )}
                        </div>
                      </td>
                      <td className="py-2 text-right tabular-nums text-muted-foreground">{c.requests}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
