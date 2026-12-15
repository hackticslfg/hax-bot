import { type ComponentProps, type ComponentType, createElement, lazy } from "react";

const loaders = new Set<() => Promise<unknown>>();

/**
 * A dialog whose code comes when it first renders (React's `lazy`) and, before that, in the background once the
 * workspace's first page is up (`preloadDialogs`): the first page doesn't wait for it, and opening it doesn't either.
 * Once its code is here it renders directly: a `lazy` still suspends on its first render even with its code loaded,
 * and React holds suspended content back for a moment before showing it.
 */
// biome-ignore lint/suspicious/noExplicitAny: the same bound as React's own `lazy`, any component's props
export function lazyDialog<T extends ComponentType<any>>(load: () => Promise<T>) {
  let loaded: T | null = null;
  let loading: Promise<T> | null = null;
  const get = () => {
    loading ??= load().then(
      (component) => {
        loaded = component;
        return component;
      },
      (error: unknown) => {
        // A failed fetch (offline, a deploy in between) tries again on the next open.
        loading = null;
        throw error;
      },
    );
    return loading;
  };
  loaders.add(get);
  const Lazy = lazy(() => get().then((component) => ({ default: component })));
  function Dialog(props: ComponentProps<T>) {
    "use no memo";
    const Shown = (loaded ?? Lazy) as ComponentType<ComponentProps<T>>;
    return createElement(Shown, props);
  }
  /** Its code, now: what must draw it in the very frame it opens (a view transition's last picture) waits for it. */
  Dialog.load = get;
  return Dialog;
}

/** How long after the workspace's first page dialog chunks begin preloading while idle. */
const PRELOAD_DELAY_MS = 4_000;
/** How many lazy dialog chunks to fetch per idle slice (avoids 48 concurrent fetches starving conversation switches). */
const PRELOAD_BATCH = 4;
const PRELOAD_GAP_MS = 350;

/**
 * Fetches every `lazyDialog` known so far while the browser is idle, staggered in small batches so early
 * conversation switches never compete with dozens of modal chunks; a failure is left for the dialog's own open.
 */
export function preloadDialogs() {
  if (import.meta.env?.MODE === "test") return;
  let cancelled = false;
  let timer = 0;
  let idleId = 0;
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  const queue = [...loaders];
  let at = 0;

  const nextSlice = () => {
    if (cancelled || at >= queue.length) return;
    const end = Math.min(at + PRELOAD_BATCH, queue.length);
    for (; at < end; at++) void queue[at]?.().catch(() => undefined);
    if (at < queue.length) {
      timer = window.setTimeout(scheduleIdle, PRELOAD_GAP_MS);
    }
  };

  const scheduleIdle = () => {
    if (cancelled || at >= queue.length) return;
    if (typeof w.requestIdleCallback === "function") {
      idleId = w.requestIdleCallback(nextSlice, { timeout: PRELOAD_DELAY_MS });
    } else {
      nextSlice();
    }
  };

  timer = window.setTimeout(scheduleIdle, PRELOAD_DELAY_MS);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
    if (idleId && typeof w.cancelIdleCallback === "function") w.cancelIdleCallback(idleId);
  };
}
