import {
  connectNifty,
  disconnectNifty,
  HOOK_LIMIT_PER_IP,
  type NiftyDeps,
  niftyStatus,
  outboundFetch,
  receiveNiftyEvent,
  setNiftyEnabled,
} from "@agenteschat/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { requestLimitIp } from "../http/client-ip";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./app/context";
import { readWebhookText } from "./webhook-body";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const niftyDeps = (deps: AppDeps): NiftyDeps => ({
  db: deps.db,
  keyWrappers: [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers],
  fetch: deps.extras?.http ?? outboundFetch(),
});

/** The Nifty bot's webhook (ADR 0269): public, checked by the signature Nifty makes with the webhook's secret. */
export function registerNiftyReceiver(api: OpenAPIHono, deps: AppDeps) {
  api.post("/integrations/nifty/:installId/events", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    if (!(await deps.adapters.rateLimiter.consume(`nifty-hook-ip:${ip}`, HOOK_LIMIT_PER_IP)).allowed) {
      c.header("retry-after", "60");
      return c.json({ error: "rate limited" }, 429);
    }
    const installId = c.req.param("installId");
    if (!UUID.test(installId)) return c.json({ error: "not found" }, 404);
    const raw = await readWebhookText(c.req.raw, 1_000_000);
    if (raw === null) return c.json({ error: "too large" }, 413);
    const result = await receiveNiftyEvent(
      {
        ...niftyDeps(deps),
        pubsub: deps.adapters.pubsub,
        rateLimiter: deps.adapters.rateLimiter,
        wakeWorkers: deps.wakeWorkers,
      },
      installId,
      raw,
      c.req.raw.headers,
    );
    return c.json({ outcome: result.outcome }, result.status);
  });
}

const View = z
  .object({
    enabled: z.boolean(),
    install: z
      .object({
        channelId: z.string(),
        botName: z.string(),
        botMemberId: z.string(),
        status: z.enum(["active", "broken"]),
        lastError: z.string().nullable(),
        createdAt: z.string(),
      })
      .nullable(),
  })
  .openapi("NiftyStatus");

/** Settings › Integrations › Nifty: who may `manage_connectors` turns it on, connects the bot and removes it. */
export function niftyRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const tags = ["Nifty"];
  const path = "/organizations/{orgId}/nifty";
  app.openapi(
    createRoute({
      method: "get",
      path,
      tags,
      security,
      summary: "Whether Nifty is on and its bot",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => c.json(await niftyStatus(deps.db, c.get("user").id, c.req.valid("param").orgId), 200),
  );
  app.openapi(
    createRoute({
      method: "put",
      path: `${path}/enabled`,
      tags,
      security,
      summary: "Turn Nifty on or off for the workspace (off by default)",
      request: { params: OrgParams, body: body(z.object({ enabled: z.boolean() })) },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => {
      const { enabled } = c.req.valid("json");
      return c.json(await setNiftyEnabled(deps.db, c.get("user").id, c.req.valid("param").orgId, enabled), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path,
      tags,
      security,
      summary: "Connect the bot with its Nifty member's personal access token (never shown again)",
      request: {
        params: OrgParams,
        body: body(z.object({ channelId: z.uuid(), token: z.string().min(1).max(512) })),
      },
      responses: { 201: json(View), ...errors },
    }),
    async (c) => {
      const d = { ...niftyDeps(deps), publicUrl: deps.config.PUBLIC_URL };
      return c.json(await connectNifty(d, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json")), 201);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path,
      tags,
      security,
      summary: "Disconnect the bot: its webhook is removed in Nifty; its token is revoked there by a person",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ webhookRemoved: z.boolean() })), ...errors },
    }),
    async (c) => c.json(await disconnectNifty(niftyDeps(deps), c.get("user").id, c.req.valid("param").orgId), 200),
  );
  return app;
}
