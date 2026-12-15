import { Outlet, useRouterState } from "@tanstack/react-router";
import { Activity, type ComponentType, lazy, Suspense, useState } from "react";
import type { ChannelPage as ChannelPageFn } from "@/pages/ChannelPage";
import type { DmPage as DmPageFn } from "@/pages/DmPage";

/** Number of recently visited conversations kept warm inside React `<Activity mode="hidden">` panes. */
const POOL_MAX = 6;

type ChannelProps = Parameters<typeof ChannelPageFn>[0];
type DmProps = Parameters<typeof DmPageFn>[0];

let channelPromise: Promise<{ default: ComponentType<ChannelProps> }> | null = null;
const loadChannel = () => {
  channelPromise ??= import("@/pages/ChannelPage").then((m) => ({ default: m.ChannelPage }));
  return channelPromise;
};
const LazyChannelPage = lazy(loadChannel);

let dmPromise: Promise<{ default: ComponentType<DmProps> }> | null = null;
const loadDm = () => {
  dmPromise ??= import("@/pages/DmPage").then((m) => ({ default: m.DmPage }));
  return dmPromise;
};
const LazyDmPage = lazy(loadDm);

/** Preloads the conversation page chunks on sidebar hover so cold first clicks don't wait on module fetch. */
export function preloadConversationChunk(kind: "channel" | "dm") {
  if (kind === "channel") void loadChannel().catch(() => undefined);
  else void loadDm().catch(() => undefined);
}

function ConversationLoadingShell() {
  return (
    <main className="shell__main shell__main--chat" aria-busy="true">
      <header className="channel__header" />
    </main>
  );
}

function PooledChannel({ channelId }: { channelId: string }) {
  return (
    <Suspense fallback={<ConversationLoadingShell />}>
      <LazyChannelPage channelId={channelId} />
    </Suspense>
  );
}

function PooledDm({ target }: { target: { agentId: string } | { userId: string } }) {
  return (
    <Suspense fallback={<ConversationLoadingShell />}>
      <LazyDmPage target={target} />
    </Suspense>
  );
}

type PoolEntry =
  | { key: string; kind: "channel"; id: string }
  | { key: string; kind: "dm-agent"; id: string }
  | { key: string; kind: "dm-person"; id: string };

interface RouteMatch {
  entry: PoolEntry | null;
  evictKey: string | null;
}

function selectConversationKey(
  orgId: string,
  leaf: { routeId?: string; params?: unknown; search?: unknown } | undefined,
): string {
  if (!leaf) return "";
  const params = (leaf.params ?? {}) as Record<string, unknown>;
  if (params.orgId !== orgId) return "";
  const search = (leaf.search ?? {}) as Record<string, unknown>;
  const hasJump =
    (typeof search.m === "string" && search.m.length > 0) ||
    (typeof search.adjust === "string" && search.adjust.length > 0);
  const prefix = hasJump ? "evict:" : "";

  if (leaf.routeId === "/org/$orgId/c/$channelId" && typeof params.channelId === "string" && params.channelId) {
    return `${prefix}c:${params.channelId}`;
  }
  if (leaf.routeId === "/org/$orgId/dm/agent/$agentId" && typeof params.agentId === "string" && params.agentId) {
    return `${prefix}dm-agent:${params.agentId}`;
  }
  if (leaf.routeId === "/org/$orgId/dm/person/$userId" && typeof params.userId === "string" && params.userId) {
    return `${prefix}dm-person:${params.userId}`;
  }
  return "";
}

function parseConversationKey(routeKey: string): RouteMatch {
  if (!routeKey) return { entry: null, evictKey: null };
  if (routeKey.startsWith("evict:")) return { entry: null, evictKey: routeKey.slice("evict:".length) };
  if (routeKey.startsWith("c:")) {
    return { entry: { key: routeKey, kind: "channel", id: routeKey.slice("c:".length) }, evictKey: null };
  }
  if (routeKey.startsWith("dm-agent:")) {
    return { entry: { key: routeKey, kind: "dm-agent", id: routeKey.slice("dm-agent:".length) }, evictKey: null };
  }
  if (routeKey.startsWith("dm-person:")) {
    return { entry: { key: routeKey, kind: "dm-person", id: routeKey.slice("dm-person:".length) }, evictKey: null };
  }
  return { entry: null, evictKey: null };
}

/**
 * Keeps the last `POOL_MAX` visited conversations mounted inside React 19 `<Activity mode="visible" | "hidden">`.
 * Switching back to a recent conversation flips `mode="visible"` in a single frame — zero DOM teardown/rebuild,
 * zero Markdown re-parsing, zero GC pause — while inactive conversations have their effects paused and zero layout cost.
 */
export function ConversationOutlet({ orgId }: { orgId: string }) {
  // Follow the exact committed leaf match in `s.matches` (the exact array `<Outlet />` renders), returning a
  // primitive string so `useRouterState`'s referential equality never triggers extra renders or store loops.
  const routeKey = useRouterState({
    select: (s) => selectConversationKey(orgId, s.matches[s.matches.length - 1]),
  });
  const { entry: active, evictKey } = parseConversationKey(routeKey);

  const [poolState, setPoolState] = useState<{ orgId: string; entries: PoolEntry[]; order: string[] }>({
    orgId,
    entries: [],
    order: [],
  });

  // Synchronize pool during render so the active conversation renders on the very first commit frame.
  let entries = poolState.orgId === orgId ? poolState.entries : [];
  let order = poolState.orgId === orgId ? poolState.order : [];
  let changed = poolState.orgId !== orgId;

  if (evictKey && entries.some((e) => e.key === evictKey)) {
    entries = entries.filter((e) => e.key !== evictKey);
    order = order.filter((k) => k !== evictKey);
    changed = true;
  }

  if (active) {
    const exists = entries.some((e) => e.key === active.key);
    const alreadyNewest = order[order.length - 1] === active.key;
    if (!exists || !alreadyNewest) {
      const nextOrder = [...order.filter((k) => k !== active.key), active.key];
      let nextEntries = exists ? entries : [...entries, active];
      // Preserve DOM order of kept entries (never reorder siblings in JSX, which resets WebKit scrollTop)
      // and evict only the least recently used entry when exceeding `POOL_MAX`.
      while (nextOrder.length > POOL_MAX) {
        const oldest = nextOrder.shift();
        if (oldest) nextEntries = nextEntries.filter((e) => e.key !== oldest);
      }
      entries = nextEntries;
      order = nextOrder;
      changed = true;
    }
  }

  if (changed) {
    setPoolState({ orgId, entries, order });
  }

  // Render the active route (whether `<Outlet />` or the active pooled `<Activity>`) first in DOM order so any
  // document-level selector (`document.querySelector(".channel__header")`, accessibility landmarks, tests) always
  // resolves the visible conversation first, while `ChannelPage` preserves scroll across Activity transitions.
  const orderedEntries = active
    ? [...entries.filter((e) => e.key === active.key), ...entries.filter((e) => e.key !== active.key)]
    : entries;

  return (
    <>
      {active === null && <Outlet />}
      {orderedEntries.map((item) => {
        const mode = active?.key === item.key ? "visible" : "hidden";
        return (
          <Activity key={`${orgId}:${item.key}`} mode={mode}>
            {item.kind === "channel" ? (
              <PooledChannel channelId={item.id} />
            ) : item.kind === "dm-agent" ? (
              <PooledDm target={{ agentId: item.id }} />
            ) : (
              <PooledDm target={{ userId: item.id }} />
            )}
          </Activity>
        );
      })}
    </>
  );
}
