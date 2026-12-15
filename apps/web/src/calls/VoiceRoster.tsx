import { useChannelCall } from "@agenteschat/client";
import { callIdentity } from "@agenteschat/client/lib/call-card";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useCallState, useCalls } from "./CallProvider";
import { useCallName } from "./CallTile";

/** Under a voice channel in the sidebar: who is in its call now, the one speaking marked (when this tab is in it). */
export function VoiceRoster({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const call = useChannelCall(org.id, channelId, Boolean(calls?.available));
  const speaking = useCallState((s) => (s.channelId === channelId ? s.members : null));
  const name = useCallName();
  if (!calls?.available || !call) return null;
  const inCall = call.participants.filter((p) => p.state === "in" || p.state === "joining");
  if (inCall.length === 0) return null;
  return (
    <ul className="voice-roster" aria-label={t("call.people", { count: inCall.length })}>
      {inCall.map((p) => {
        const live = speaking?.find((m) => m.identity === callIdentity(p.kind, p.id));
        return (
          <li
            key={`${p.kind}:${p.id}`}
            className="voice-roster__row ac-iconline"
            data-joining={p.state === "joining" || undefined}
          >
            <span className="voice-roster__face">
              <ActorAvatar
                actor={{ type: p.kind, id: p.id }}
                name={name(p.kind, p.id)}
                size="xs"
                speaking={live?.speaking || live?.activity === "speaking"}
              />
            </span>
            <span className="voice-roster__name">{name(p.kind, p.id)}</span>
          </li>
        );
      })}
    </ul>
  );
}
