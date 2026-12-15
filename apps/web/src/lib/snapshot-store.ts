import type { SnapshotStorage } from "@agenteschat/client";
import { desktopCache, hasDesktopCache } from "./desktop";

const DB = "agentes";
const DB_VERSION = 2;
const STORE = "snapshot";
const CHATS_STORE = "chats";
const KEY = "chats";

/** In-memory mirror of tier-2 chat snapshots so `chats.readNow` answers synchronously on desktop and web. */
const chatMemory = new Map<string, string>();
let shellMemory: string | null = null;
let seededFromDesktop = false;

function seedDesktopMemory() {
  if (seededFromDesktop) return;
  seededFromDesktop = true;
  const preloaded = desktopCache.preload();
  if (!preloaded) return;
  for (const [k, v] of Object.entries(preloaded)) {
    if (typeof v !== "string") continue;
    if (k === "shell") shellMemory = v;
    else if (k.startsWith("chat:")) chatMemory.set(k.slice(5), v);
  }
}

/** One IndexedDB connection, opened on first use (null where IndexedDB is blocked: private mode, old browsers). */
let db: Promise<IDBDatabase | null> | null = null;
function open(): Promise<IDBDatabase | null> {
  db ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
        if (!d.objectStoreNames.contains(CHATS_STORE)) d.createObjectStore(CHATS_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return db;
}

async function run<T>(
  storeName: string,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  const conn = await open();
  if (!conn) return null;
  return new Promise((resolve) => {
    try {
      const req = op(conn.transaction(storeName, mode).objectStore(storeName));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Loads persisted browser IndexedDB tier-2 chats into `chatMemory` in the background so switches hydrate synchronously. */
async function warmBrowserChats() {
  const conn = await open();
  if (!conn?.objectStoreNames.contains(CHATS_STORE)) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = conn.transaction(CHATS_STORE, "readonly");
      const store = tx.objectStore(CHATS_STORE);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        if (typeof cursor.key === "string" && typeof cursor.value === "string" && !chatMemory.has(cursor.key)) {
          chatMemory.set(cursor.key, cursor.value);
        }
        cursor.continue();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * The conversations snapshot (`createSnapshot`):
 * - Inside the Tauri desktop app: synchronous in-RAM mirror pre-populated from Rust before line 1 of JS runs,
 *   persisted asynchronously on Rust's background disk writer (zero WKWebView IndexedDB stalls).
 * - Outside the desktop app: IndexedDB with a tier-2 per-chat store warmed into RAM on boot.
 */
export const snapshotStore: SnapshotStorage = {
  readNow: () => {
    seedDesktopMemory();
    return shellMemory;
  },
  read: async () => {
    seedDesktopMemory();
    if (shellMemory !== null) return shellMemory;
    if (hasDesktopCache()) {
      const native = await desktopCache.get("shell");
      if (native !== null) {
        shellMemory = native;
        return native;
      }
    }
    const value = await run<unknown>(STORE, "readonly", (s) => s.get(KEY));
    if (typeof value === "string") {
      shellMemory = value;
      void warmBrowserChats();
      return value;
    }
    return null;
  },
  write: async (value) => {
    shellMemory = value;
    if (hasDesktopCache()) {
      const preloaded = desktopCache.preload();
      if (preloaded) preloaded.shell = value;
      await desktopCache.set("shell", value);
      return;
    }
    await run(STORE, "readwrite", (s) => s.put(value, KEY));
  },
  remove: async () => {
    shellMemory = null;
    chatMemory.clear();
    if (hasDesktopCache()) {
      const preloaded = desktopCache.preload();
      if (preloaded) {
        for (const k of Object.keys(preloaded)) delete preloaded[k];
      }
      await desktopCache.clear();
      return;
    }
    await Promise.all([run(STORE, "readwrite", (s) => s.delete(KEY)), run(CHATS_STORE, "readwrite", (s) => s.clear())]);
  },
  chats: {
    readNow: (chat) => {
      seedDesktopMemory();
      return chatMemory.get(chat) ?? null;
    },
    write: async (chat, value) => {
      chatMemory.set(chat, value);
      if (hasDesktopCache()) {
        const key = `chat:${chat}`;
        const preloaded = desktopCache.preload();
        if (preloaded) preloaded[key] = value;
        await desktopCache.set(key, value);
        return;
      }
      await run(CHATS_STORE, "readwrite", (s) => s.put(value, chat));
    },
    remove: async (chat) => {
      chatMemory.delete(chat);
      if (hasDesktopCache()) {
        const key = `chat:${chat}`;
        const preloaded = desktopCache.preload();
        if (preloaded) delete preloaded[key];
        await desktopCache.remove(key);
        return;
      }
      await run(CHATS_STORE, "readwrite", (s) => s.delete(chat));
    },
  },
};

type Hydrator = (orgId: string, channelId: string) => boolean;
let activeHydrator: Hydrator | null = null;

/** Registers the running snapshot's tier-2 `hydrateChat` so route loaders and prefetches hydrate chats synchronously. */
export function registerChatHydrator(hydrate: Hydrator) {
  activeHydrator = hydrate;
}

/** Hydrates a single conversation's cached messages/threads/cards synchronously (<1ms) if saved on this device. */
export function hydrateSavedChat(orgId: string, channelId: string): boolean {
  return activeHydrator?.(orgId, channelId) ?? false;
}
