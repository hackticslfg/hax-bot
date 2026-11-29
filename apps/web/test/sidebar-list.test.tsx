import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { STORAGE_KEYS } from "@/lib/storage";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  type FakeState,
  GENERAL_ID,
  ORG_ID,
  seedDm,
  seedState,
  withChatPrefs,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * How the sidebar lists people and agents (the chat settings' "Lista de conversas"): detailed by default, like the
 * phone's home (a big face, the role as a tag, the time, the last message under the name and the marks beside the
 * count), or one compact line. Its width is the person's (the handle on its edge), and shrunk to its column a team's
 * sidebar keeps the conversations as faces.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const nav = () => document.getElementById("app-nav") as HTMLElement;
const agentRow = (id: string) => nav().querySelector(`[data-agent-row="${id}"] a.sidebar__item`) as HTMLElement;
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
/** Ada wrote last and two of hers wait; I wrote last to João; Atlas talks only to me and has said nothing yet. */
const team = (prefs: Parameters<typeof withChatPrefs>[1] = {}) => {
  const state = withChatPrefs(seedState(), prefs);
  const atlas = state.agents.find((a) => a.id === ATLAS_ID);
  if (atlas) atlas.audience = { mode: "people", userIds: ["u-walter"] };
  seedDm(state, { type: "agent", id: ADA_ID }, { ago: 30, unread: 2, body: "Separei três ideias para a campanha" });
  const joao = seedDm(state, { type: "person", id: "u-joao" }, { ago: 90, body: "Viu o orçamento?" });
  const mine = state.messages.find((m) => m.channelId === joao);
  if (mine) mine.author = { type: "person", id: "u-walter" };
  return state;
};
const go = async (state: FakeState) => {
  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
  await settle(10);
};

describe("the detailed list (the default)", () => {
  test("an agent: its role as a tag, the time, its last message, and its mark beside the count", async () => {
    await go(team());
    expect(nav().dataset.list).toBe("detailed");
    const ada = agentRow(ADA_ID);
    expect(ada.classList.contains("sidebar__item--lines")).toBe(true);
    expect(ada.querySelector(".sidebar__lines-top .sidebar__kind")?.textContent).toBe("Dev");
    expect(ada.querySelector(".sidebar__time")?.textContent).not.toBe("");
    expect(ada.querySelector(".sidebar__preview")?.textContent).toBe("Separei três ideias para a campanha");
    // Everyone may talk to it: a globe, and the count beside it (never in its place).
    const marks = ada.querySelector(".sidebar__marks") as HTMLElement;
    expect(marks.querySelector(".sidebar__open")?.getAttribute("aria-label")).toBe("Todos do workspace");
    expect(within(marks).getByRole("img", { name: "2 mensagens não lidas" }).textContent).toBe("2");
  });

  test("my own last message says so; a conversation with nothing yet says that; a lock for who talks to few", async () => {
    await go(team());
    const joao = within(nav()).getByRole("link", { name: /João/ });
    expect(joao.querySelector(".sidebar__preview")?.textContent).toBe("Você: Viu o orçamento?");
    expect(joao.querySelector(".sidebar__kind")).toBeNull();
    const atlas = agentRow(ATLAS_ID);
    expect(atlas.querySelector(".sidebar__preview")?.textContent).toBe("Nenhuma mensagem ainda");
    expect(atlas.querySelector(".sidebar__time")).toBeNull();
    expect(atlas.querySelector(".sidebar__marks .sidebar__lock")).not.toBeNull();
    expect(atlas.querySelector(".sidebar__open")).toBeNull();
  });
});

describe("the compact list", () => {
  test("one line: the name, the role's tag, the marks and the count; no last message", async () => {
    await go(team({ listStyle: "compact" }));
    expect(nav().dataset.list).toBe("compact");
    const ada = agentRow(ADA_ID);
    expect(ada.classList.contains("sidebar__item--line")).toBe(true);
    expect(ada.querySelector(".sidebar__preview")).toBeNull();
    expect(ada.querySelector(":scope > .sidebar__kind")?.textContent).toBe("Dev");
    const marks = ada.querySelector(":scope > .sidebar__marks") as HTMLElement;
    expect(marks.querySelector(".sidebar__open")).not.toBeNull();
    expect(marks.querySelector(".sidebar__unread")?.textContent).toBe("2");
  });

  test("the chat settings switch it, saved with the other chat choices", async () => {
    const state = team();
    await renderApp(`/org/${ORG_ID}/settings/account`, { api: createFakeApi(state) });
    await settle(8);
    const list = screen().getByRole("radiogroup", { name: "Lista de conversas" });
    expect(within(list).getByRole("radio", { name: "Detalhada" }).getAttribute("aria-checked")).toBe("true");
    await click(within(list).getByRole("radio", { name: "Compacta" }));
    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { listStyle: "compact" }] });
    expect(nav().dataset.list).toBe("compact");
  });
});

describe("the sidebar's width", () => {
  test("the handle on its edge: arrows change it a step and keep it, a double click gives back the default", async () => {
    await go(team());
    const grip = within(nav()).getByRole("separator", { name: "Largura da barra lateral" });
    expect(grip.getAttribute("aria-valuemin")).toBe("272");
    expect(grip.getAttribute("aria-valuemax")).toBe("480");
    await act(async () => fireEvent.keyDown(grip, { key: "End" }));
    await settle(2);
    expect(nav().style.getPropertyValue("--sidebar-w")).toBe("480px");
    expect(localStorage.getItem(`${STORAGE_KEYS.sidebarWidth}.u-walter.${ORG_ID}`)).toBe("480");
    await act(async () => fireEvent.doubleClick(grip));
    await settle(2);
    expect(nav().style.getPropertyValue("--sidebar-w")).toBe("");
    expect(localStorage.getItem(`${STORAGE_KEYS.sidebarWidth}.u-walter.${ORG_ID}`)).toBeNull();
  });

  test("shrunk to its column, a team's sidebar keeps the conversations under the tools, and no handle", async () => {
    await go(team());
    await click(within(nav()).getByRole("button", { name: "Minimizar barra lateral" }));
    expect(nav().getAttribute("data-rail")).toBe("true");
    const column = within(nav()).getByRole("toolbar", { name: "Ferramentas" });
    const list = column.querySelector(".sidebar__col-list") as HTMLElement;
    expect(
      list.querySelector(`[data-agent-row="${ADA_ID}"] a[href="/org/${ORG_ID}/dm/agent/${ADA_ID}"]`),
    ).not.toBeNull();
    expect(within(list).getByRole("link", { name: /general/ })).toBeTruthy();
    expect(within(list).getByRole("img", { name: "2 mensagens não lidas" })).toBeTruthy();
    expect(within(nav()).queryByRole("separator", { name: "Largura da barra lateral" })).toBeNull();
    // Back as it was: the collapse is remembered for the next screens.
    await click(within(nav()).getByRole("button", { name: "Expandir barra lateral" }));
    expect(nav().getAttribute("data-rail")).toBe("false");
  });
});
