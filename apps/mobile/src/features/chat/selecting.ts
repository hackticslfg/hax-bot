import { parseMarkdown, plainInline } from "@agenteschat/ui/markdown";
import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * "Select text" in a message's menu: that message's words open in place, in the conversation, to select with the
 * system's handles, and a bar over the field copies or quotes what is selected (`SelectingBar`). One message at a time,
 * kept per screen: a thread's screen over its channel's has its own.
 */
export interface Selecting {
  id: string;
  /** The words selected in it now ("" with none). */
  picked: string;
}

export interface SelectingStore {
  get: () => Selecting | null;
  start: (id: string) => void;
  pick: (id: string, text: string) => void;
  /** Ends it; with an id, only if that message is the one open. */
  end: (id?: string) => void;
  subscribe: (listener: () => void) => () => void;
}

/** A screen's store, made once (`useState(createSelecting)`). */
export function createSelecting(): SelectingStore {
  let current: Selecting | null = null;
  const listeners = new Set<() => void>();
  const set = (next: Selecting | null) => {
    current = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => current,
    start: (id) => set({ id, picked: "" }),
    pick: (id, text) => {
      if (current?.id !== id || current.picked === text) return;
      set({ id, picked: text });
    },
    end: (id) => {
      if (!current || (id !== undefined && current.id !== id)) return;
      set(null);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const SelectingContext = createContext<SelectingStore | null>(null);

const NO_STORE = () => () => {};
const NOTHING = () => null;

/** Whether this message's words are the ones open to select (a row reads only its own answer). */
export function useSelectingThis(id: string): boolean {
  const store = useContext(SelectingContext);
  const read = () => store?.get()?.id === id;
  return useSyncExternalStore(store?.subscribe ?? NO_STORE, read, read);
}

/** The message open to select on this screen, and what is selected in it. */
export function useSelectingNow(store: SelectingStore | null): Selecting | null {
  return useSyncExternalStore(store?.subscribe ?? NO_STORE, store?.get ?? NOTHING, store?.get ?? NOTHING);
}

const plain = (text: string) =>
  plainInline(text)
    .replace(/[ \t]+/g, " ")
    .trim();

/**
 * A message's words as they read, to select: each block its own paragraph (a blank line between), a list's items with
 * their marks, a quote's lines, code as written; the marks of bold, links and mentions gone (`plainInline`).
 */
export function selectableText(body: string): string {
  const parts = parseMarkdown(body, { breaks: true }).flatMap((b): string[] => {
    switch (b.type) {
      case "paragraph":
      case "heading":
        return [plain(b.text)];
      case "list":
        return [b.items.map((item, i) => `${b.ordered ? `${(b.start ?? 1) + i}.` : "•"} ${plain(item)}`).join("\n")];
      case "quote":
        return [b.lines.map(plain).join("\n")];
      case "code":
        return [b.text];
      case "table":
        return [[b.header, ...b.rows].map((row) => row.map(plain).join(" · ")).join("\n")];
      case "details":
        return [plain(b.summary), selectableText(b.body)];
      default:
        return [];
    }
  });
  return parts.filter(Boolean).join("\n\n") || body.trim();
}
