import { useChannels, useDms } from "@agenteschat/client";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { useOrg } from "@/components/org-context";

/** Opens a conversation by its channel: a DM at its own address, a channel at its. */
export function useOpenConversation() {
  const { org } = useOrg();
  const dms = useDms(org.id);
  const navigate = useNavigate();
  return useCallback(
    (channelId: string) => {
      const dm = dms.data?.find((d) => d.channelId === channelId);
      if (dm?.with.type === "agent")
        return void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: dm.with.id } });
      if (dm)
        return void navigate({ to: "/org/$orgId/dm/person/$userId", params: { orgId: org.id, userId: dm.with.id } });
      void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId } });
    },
    [dms.data, navigate, org.id],
  );
}

/** The conversation's name in a line: the DM's other side, or the channel's name. */
export function useConversationName() {
  const { org } = useOrg();
  const dms = useDms(org.id);
  const channels = useChannels(org.id);
  return (channelId: string | null) => {
    if (!channelId) return "";
    const dm = dms.data?.find((d) => d.channelId === channelId);
    return dm?.with.name ?? channels.data?.find((c) => c.id === channelId)?.name ?? "";
  };
}

/** Whether a conversation is a DM (its call is "Call with Ada"). */
export function useIsDm() {
  const { org } = useOrg();
  const dms = useDms(org.id);
  return (channelId: string) => Boolean(dms.data?.some((d) => d.channelId === channelId));
}
