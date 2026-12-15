import {
  applyVoiceEvents,
  type CallsEngine,
  safeEqual,
  type VoiceEvent,
  voiceChat,
  voiceContext,
  voiceHandoff,
  voiceReply,
} from "@agenteschat/engine";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, domainErrorResponse, errorResponse, routeOf, validationHook } from "../http/errors";
import type { Logger } from "../logger";
import { json } from "../routes/app/context";
import { VoiceChat, VoiceContext, VoiceEvents, VoiceHandoff, VoiceOk, VoicePosted, VoiceReply } from "./schemas";

export const VOICE_PREFIX = "/api/voice/v1";

const tags = ["Voice"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong bridge token"),
  403: errorResponse("Not allowed (`call.agent_not_in`, `call.speaker`)"),
  404: errorResponse("No such call (`call.not_found`)"),
  409: errorResponse("The call ended (`call.ended`)"),
};
const body = <T extends z.ZodType>(schema: T) => ({ required: true, content: { "application/json": { schema } } });

/**
 * The voice service's way back in (ADR 0298): what it heard and saw in calls, and an agent's spoken answers, behind
 * `VOICE_BRIDGE_TOKEN`. Served only by the operator listener, never by `createApp`; no other token opens it and this
 * one opens nothing else. Each call is logged (method, route, status), never its content.
 */
export function createVoiceBridgeApp(calls: CallsEngine, token: string, version: string, log?: Logger) {
  const api = new OpenAPIHono({ defaultHook: validationHook() });
  api.openAPIRegistry.registerComponent("securitySchemes", "voice", {
    type: "http",
    scheme: "bearer",
    description: "This server's `VOICE_BRIDGE_TOKEN`. It opens only these routes.",
  });
  api.use("*", async (c, next) => {
    try {
      await next();
    } finally {
      log?.info("voice bridge call", { method: c.req.method, route: routeOf(c), status: c.res?.status ?? 500 });
    }
  });
  api.use("*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!safeEqual(given, token)) return apiError(c, 401, "unauthorized", "Missing or wrong bridge token");
    await next();
  });

  api.openapi(
    createRoute({
      method: "post",
      path: "/events",
      tags,
      summary: "What happened in calls: who came and went, agents' states, activity, what was said, rooms closed",
      description: "Each event is safe to send twice. Up to 200 a request, applied in order.",
      request: { body: body(VoiceEvents) },
      responses: { 200: json(VoiceOk), ...errors },
    }),
    async (c) => {
      const { events } = c.req.valid("json");
      await applyVoiceEvents(calls, events as VoiceEvent[]);
      return c.json({ ok: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/calls/{callId}/context",
      tags,
      summary: "What an agent needs to speak in the call",
      request: {
        params: z.object({ callId: z.uuid() }),
        query: z.object({ agentId: z.uuid() }),
      },
      responses: { 200: json(VoiceContext), ...errors },
    }),
    async (c) => {
      const { callId } = c.req.valid("param");
      const { agentId } = c.req.valid("query");
      return c.json(await voiceContext(calls, callId, agentId), 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/reply",
      tags,
      summary: "An agent's spoken answer, streamed as it is written",
      description:
        'NDJSON: one `{"delta":"…"}` line per piece of text, then `{"done":true,"costNanoUsd":n}`; ' +
        'a failure after the first line ends with `{"error":"<code>"}`. Refused before any line when the call ' +
        "isn't live, the agent isn't in it, or the workspace can't work now.",
      request: { body: body(VoiceReply) },
      responses: {
        200: { description: "NDJSON lines", content: { "application/x-ndjson": { schema: z.string() } } },
        ...errors,
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const encoder = new TextEncoder();
      // The service hangs up when someone talks over the agent: the model call stops with it.
      const hangUp = new AbortController();
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start: (ctl) => {
          controller = ctl;
        },
        cancel: () => hangUp.abort(),
      });
      const line = (o: object) => {
        if (hangUp.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(o)}\n`));
        } catch {}
      };
      let spoke!: () => void;
      const firstWord = new Promise<void>((resolve) => {
        spoke = resolve;
      });
      const reply = voiceReply(calls, { ...input, signal: hangUp.signal }, (delta) => {
        spoke();
        line({ delta });
      });
      // A refusal before the first word (an ended call, an agent not in it, a held workspace) answers as an error.
      await Promise.race([firstWord, reply]);
      void reply
        .then(
          ({ costNanoUsd }) => line({ done: true, costNanoUsd }),
          (error) => line({ error: (error as { code?: string }).code ?? "reply_failed" }),
        )
        .finally(() => {
          try {
            controller.close();
          } catch {}
        });
      return new Response(stream, {
        headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" },
      }) as never;
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/handoff",
      tags,
      summary: "Real work asked for out loud: posted as the person who said it, naming the agent",
      request: { body: body(VoiceHandoff) },
      responses: { 200: json(VoicePosted), ...errors },
    }),
    async (c) => c.json(await voiceHandoff(calls, c.req.valid("json")), 200),
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/chat",
      tags,
      summary: "An agent's short written answer in the call's conversation",
      request: { body: body(VoiceChat) },
      responses: { 200: json(VoicePosted), ...errors },
    }),
    async (c) => c.json(await voiceChat(calls, c.req.valid("json")), 200),
  );

  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "agentes.chat voice bridge",
      version,
      description:
        "For the voice service that hosts calls with agents (ADR 0298): what it heard and saw in calls, and the agents' spoken answers through the Model Gateway.",
    },
    servers: [{ url: VOICE_PREFIX }],
    security: [{ voice: [] }],
  });

  const app = new OpenAPIHono();
  app.onError((error, c) => {
    const mapped = domainErrorResponse(error, c);
    if (mapped) return mapped;
    log?.error("unhandled error", { method: c.req.method, route: routeOf(c), status: 500, error, stack: error.stack });
    return apiError(c, 500, "internal_error", "Something went wrong on our side");
  });
  app.route(VOICE_PREFIX, api);
  app.notFound((c) => apiError(c, 404, "not_found", "Route not found"));
  return app;
}
