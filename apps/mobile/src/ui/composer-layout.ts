/** Measure at the inline width even after the buttons move down, or a soft wrap can undo itself. */
export function composerLayout(
  text: string,
  wraps: boolean,
  plus: boolean,
  inset: number,
  button: number,
  gap: number,
) {
  const end = inset + button + gap;
  return {
    stacked: text.trim().length > 0 && (wraps || text.includes("\n")),
    left: plus ? end : 16,
    right: end,
  };
}
