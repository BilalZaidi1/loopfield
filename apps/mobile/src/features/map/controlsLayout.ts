/** Size of a round map control (IconButton's touch size) and the space between two of them. */
export const CONTROL_SIZE = 44;
export const CONTROL_GAP = 8;
/** Where the column starts at the latest: below the competition chip row. */
export const CONTROLS_TOP = 88;

/** Height of a column of `n` controls. */
export const columnHeight = (n: number) => (n <= 0 ? 0 : n * CONTROL_SIZE + (n - 1) * CONTROL_GAP);

export interface ControlsLayout {
  /** Distance of the column from the top of the screen (wide screens), or null when it sits on the panel. */
  top: number | null;
  /** Distance of the column from the bottom of the screen (phones: just above the In view panel). */
  bottom: number | null;
  /** Map key moves into the panel's header when the column has no room for it. */
  keyInPanel: boolean;
  /** No room for the other controls either (the panel is expanded on a short phone): they come back when it shrinks. */
  showColumn: boolean;
}

/**
 * The map's control column. On phones it sits just above the In view panel, as the recorder's controls do, so
 * the panel never covers it; on wide screens the panel is a card at the side and the column starts from the
 * top. `buttons` counts the controls other than Map key.
 */
export function controlsLayout({ screenH, insetTop, sheetH, buttons, wide, gap = 12 }: { screenH: number; insetTop: number; sheetH: number; buttons: number; wide: boolean; gap?: number }): ControlsLayout {
  if (wide) return { top: insetTop + CONTROLS_TOP, bottom: null, keyInPanel: false, showColumn: true };
  const bottom = sheetH + gap;
  const room = screenH - bottom - (insetTop + CONTROLS_TOP);
  return { top: null, bottom, keyInPanel: room < columnHeight(buttons + 1), showColumn: room >= columnHeight(buttons) };
}
