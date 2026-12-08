/**
 * Geometry of the long-press action menu (`MessageActionMenu`): the component draws with these
 * values and the overlay lays the menu out with the same numbers before it is rendered.
 */
export const MESSAGE_ACTION_MENU_WIDTH = 236;
export const MESSAGE_ACTION_MENU_ROW_HEIGHT = 44;
export const MESSAGE_ACTION_MENU_VERTICAL_PAD = 8;
export const MESSAGE_ACTION_MENU_SECTION_BREAK = 17;

type MenuSectionItem = { section: number };

function sectionBreaks(items: readonly MenuSectionItem[]): number {
  return items.reduce((count, item, index) => (index > 0 && item.section !== items[index - 1].section ? count + 1 : count), 0);
}

/** Height of the menu for these items, for the overlay layout. */
export function messageActionMenuHeight(items: readonly MenuSectionItem[]): number {
  if (items.length === 0) return 0;
  return (
    MESSAGE_ACTION_MENU_VERTICAL_PAD * 2 +
    items.length * MESSAGE_ACTION_MENU_ROW_HEIGHT +
    sectionBreaks(items) * MESSAGE_ACTION_MENU_SECTION_BREAK
  );
}
