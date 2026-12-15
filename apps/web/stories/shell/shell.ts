import { expect, userEvent, waitFor } from "storybook/test";
import type { FakeState } from "../../test/fake-api";

/** A story's `state` from a change to the seeded workspace that returns nothing. */
export const edited = (edit: (state: FakeState) => void) => (state: FakeState) => {
  edit(state);
  return state;
};

/**
 * On a narrow screen the sidebar is a drawer: opens it with the visible menu button, found by what it controls so it
 * works in every language. Does nothing where the sidebar is always shown.
 */
export async function openNav() {
  const toggle = [...document.querySelectorAll<HTMLElement>('button[aria-controls="app-nav"]')].find(
    (b) => b.getClientRects().length > 0,
  );
  if (!toggle) return;
  await userEvent.click(toggle);
  await waitFor(() => expect(document.getElementById("app-nav")?.dataset.open).toBe("true"), { timeout: 5000 });
}
