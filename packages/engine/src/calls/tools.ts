import { clockOf } from "../format";
import type { ToolContext, ToolDefinition } from "../tools/types";
import { untrustedBlock } from "../untrusted";
import { callChannel, callTranscript } from "./recap";

export const READ_CALL_TRANSCRIPT_TOOL = "read_call_transcript";

/**
 * What was said in a call (ADR 0298), for an agent that reads its conversation: the same reach as `read_conversation`
 * (`readable`), never more. The call's id is on its recap card.
 */
export function callTranscriptTool(readable: (ctx: ToolContext) => Promise<{ channels: string[] }>): ToolDefinition {
  return {
    name: READ_CALL_TRANSCRIPT_TOOL,
    description:
      "Read what was said in a call, line by line with who said it and when: `call_id` is on the call's recap card (`callId`).",
    scope: "context:read",
    inputSchema: {
      type: "object",
      properties: { call_id: { type: "string", maxLength: 36 } },
      required: ["call_id"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const notFound = { content: "Not found, or not a call you can read.", isError: true };
      const callId = typeof input.call_id === "string" ? input.call_id.trim() : "";
      if (!/^[0-9a-f-]{36}$/i.test(callId)) return notFound;
      const channelId = await callChannel(ctx.db, ctx.orgId, callId);
      if (!channelId || !(await readable(ctx)).channels.includes(channelId)) return notFound;
      const lines = await callTranscript(ctx.db, ctx.orgId, callId);
      if (lines.length === 0) return { content: "Nothing was heard in this call." };
      const text = lines.map((l) => `[${clockOf(l.startMs / 1000)}] ${l.speaker}: ${l.text}`).join("\n");
      return { content: untrustedBlock("call transcript", text, 60_000) };
    },
  };
}
