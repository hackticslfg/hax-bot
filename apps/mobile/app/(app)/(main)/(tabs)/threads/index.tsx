import { ThreadsScreen } from "@/features/chats/ThreadsScreen";
import { useTabRootShown } from "@/features/launch/tab-root";

/**
 * Threads: threads and missions (deep link `agenteschat://threads`).
 * Drawn once shown or once the app has launched (`useTabRootShown`).
 */
export default function ThreadsTab() {
  return useTabRootShown() ? <ThreadsScreen /> : null;
}
