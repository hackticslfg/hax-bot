import { useChannelCall } from "@agenteschat/client";
import type { CallProblem } from "@agenteschat/client/lib/call-store";
import { taskClock } from "@agenteschat/client/lib/task-manager";
import { Button, CloseButton, useNow } from "@agenteschat/ui";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useCallState, useCalls } from "./CallProvider";
import { CallControls, CallStage, useStageMembers } from "./CallStage";
import { useCallName } from "./CallTile";
import { useConversationName, useIsDm } from "./conversation";

const PROBLEM_KEY = {
  mic_blocked: "call.problem.micBlocked",
  no_webrtc: "call.problem.noWebrtc",
  connect: "call.problem.connect",
  unavailable: "call.problem.off",
  service: "call.problem.service",
} as const satisfies Record<CallProblem, string>;

/** "Call with Ada" in a DM, the channel's name elsewhere. */
function useCallTitle(channelId: string) {
  const { t } = useTranslation();
  const name = useConversationName()(channelId);
  return useIsDm()(channelId) ? t("call.withName", { name }) : name;
}

/** "3:12" since the call started, ticking. */
export function CallClock({ since }: { since: string | null }) {
  const now = useNow(since ? 1000 : false);
  if (!since) return null;
  return <span className="call-clock">{taskClock(now - Date.parse(since))}</span>;
}

/** Why the call didn't start or the mic is off, with its one way out. */
function CallProblemNotice({ problem, channelId }: { problem: CallProblem; channelId: string }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const inCall = useCallState((s) => s.callId !== null);
  if (!calls) return null;
  const action =
    problem === "no_webrtc" ? (
      <Button size="sm" asChild>
        <a href={window.location.href} target="_blank" rel="noreferrer">
          {t("call.problem.openBrowser")}
        </a>
      </Button>
    ) : problem === "unavailable" ? null : (
      <Button size="sm" onClick={() => (inCall ? calls.retryMic() : void calls.start(channelId))}>
        {t("call.problem.tryAgain")}
      </Button>
    );
  return (
    <div className="call-notice" role="alert">
      <p>{t(PROBLEM_KEY[problem])}</p>
      <div className="call-notice__acts">
        {action}
        <CloseButton onClick={calls.clearEnded} />
      </div>
    </div>
  );
}

/** The call in a compact bar over the conversation: who, how long, who is in it, my controls, open it, leave. */
function CallStrip({ title, channelId }: { title: string; channelId: string }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const startedAt = useCallState((s) => s.startedAt);
  const status = useCallState((s) => s.status);
  const { members, joining } = useStageMembers(channelId);
  const name = useCallName();
  if (!calls) return null;
  const count = members.length + joining.length;
  // The conversation's header above already names it: the bar says how many are in the call. While it connects the
  // room has reported nobody yet, so the bar says Connecting alone rather than "0 in the call".
  return (
    <section className="call-strip" aria-label={title} data-channel={channelId}>
      <span className="call-strip__who">
        {count > 0 ? <b>{t("call.people", { count })}</b> : null}
        {status === "connected" ? (
          <CallClock since={startedAt} />
        ) : (
          <span className="call-clock">
            {status === "reconnecting" ? t("call.reconnecting") : t("call.connecting")}
          </span>
        )}
        <span className="call-strip__faces">
          {[...members, ...joining].slice(0, 5).map((m) => (
            <span
              key={m.identity}
              className="call-face"
              role="img"
              aria-label={name(m.kind, m.id)}
              title={name(m.kind, m.id)}
            >
              <ActorAvatar
                actor={{ type: m.kind, id: m.id }}
                name={name(m.kind, m.id)}
                size="xs"
                speaking={m.speaking || m.activity === "speaking"}
              />
            </span>
          ))}
        </span>
      </span>
      <span className="call-strip__acts">
        <CallControls
          compact
          end={
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={"expand"}
              aria-label={t("call.expand")}
              title={t("call.expand")}
              onClick={() => calls.setExpanded(true)}
            />
          }
        />
      </span>
    </section>
  );
}

/**
 * What a conversation shows about its call (ADR 0297): the stage while this tab is in it (always in a voice channel,
 * else when opened), a bar otherwise; someone else's call to join; how the last one ended; a problem with its way out.
 * Nothing while calls are off for the workspace.
 */
export function ConversationCall({ channelId, voice = false }: { channelId: string; voice?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const mine = useCallState((s) => s.channelId === channelId);
  const s = useCallState((x) => x);
  const live = useChannelCall(org.id, channelId, Boolean(calls?.available));
  const name = useCallName();
  const title = useCallTitle(channelId);
  const markShown = calls?.markShown;
  useEffect(() => markShown?.(channelId), [markShown, channelId]);
  if (!calls || (!calls.available && !mine)) return null;
  if (mine && s.problem) return <CallProblemNotice problem={s.problem} channelId={channelId} />;
  if (mine && (s.callId || s.status === "connecting")) {
    return s.expanded || voice ? (
      <CallStage channelId={channelId} />
    ) : (
      <CallStrip title={title} channelId={channelId} />
    );
  }
  if (mine && s.ended) {
    return (
      <div className="call-notice" role="status">
        <p>{t(`call.ended.${s.ended}`)}</p>
        <div className="call-notice__acts">
          <Button size="sm" icon={"call"} onClick={() => void calls.start(channelId)}>
            {t("call.ended.again")}
          </Button>
          <CloseButton onClick={calls.clearEnded} />
        </div>
      </div>
    );
  }
  const inLive = (live?.participants ?? []).filter((p) => p.state === "in" || p.state === "joining");
  if (!live && !voice) return null;
  return (
    <section className="call-strip" aria-label={title}>
      <span className="call-strip__who">
        <b>{live ? t("call.inProgress") : t("call.nobody")}</b>
        {live && <CallClock since={live.startedAt} />}
        <span className="call-strip__faces">
          {inLive.slice(0, 5).map((p) => (
            <ActorAvatar
              key={`${p.kind}:${p.id}`}
              actor={{ type: p.kind, id: p.id }}
              name={name(p.kind, p.id)}
              size="xs"
            />
          ))}
        </span>
      </span>
      <span className="call-strip__acts">
        <Button size="sm" variant="primary" icon={"call"} onClick={() => void calls.start(channelId)}>
          {live ? t("call.join") : t("call.start")}
        </Button>
      </span>
    </section>
  );
}
