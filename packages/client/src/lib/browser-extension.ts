/** The public installer is shared by all workspaces on this server. Never include pairing data in a download. */
export const BROWSER_EXTENSION_FILE = "agentes-chat-chromium.zip";
export const BROWSER_EXTENSION_PATH = `/downloads/${BROWSER_EXTENSION_FILE}`;
export const browserExtensionUrl = (server: string) => new URL(server).origin + BROWSER_EXTENSION_PATH;
