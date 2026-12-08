import { MESSAGE_REACTION_EMOJIS } from '../types/database.types';
import { MESSAGE_ACTION_MENU_WIDTH, messageActionMenuHeight } from './chatMessageActionMenuMetrics';
import { layoutMessageMenu } from './chatMessageMenuLayout';

/** One emoji slot of the Tapback bar. */
export const MESSAGE_OVERLAY_SLOT = 50;
export const MESSAGE_OVERLAY_BAR_PADDING = 8;
export const MESSAGE_OVERLAY_BAR_HEIGHT = MESSAGE_OVERLAY_SLOT + MESSAGE_OVERLAY_BAR_PADDING * 2;
const GAP = 8;
const SIDE_INSET = 12;

export type MessageOverlayLayoutInput = {
  /** The bubble the overlay opens on, in the chat root's coordinates. */
  target: {
    isOwn: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
    rootWidth: number;
    rootHeight: number;
  };
  /** Long press (blur, preview, bar and menu) rather than a double-tap Tapback. */
  isMenu: boolean;
  canReact: boolean;
  actions: readonly { section: number }[];
  /** Below the transparent navigation bar. */
  minTop: number;
  /** Above the home indicator. */
  bottomLimit: number;
};

export type MessageOverlayLayout = {
  barWidth: number;
  barLeft: number;
  barTop: number;
  menuLeft: number;
  menuTop: number;
  /** The bar, the menu and the lifted bubble grow from the bubble's own side. */
  barTransformOrigin: string;
  menuTransformOrigin: string;
  previewTransformOrigin: string;
  previewAlignItems: 'flex-end' | 'flex-start';
};

/**
 * Where the overlay draws the Tapback bar, the action menu and the lifted bubble. A double-tap
 * Tapback keeps the bar above the bubble (below it when there is no room under the navigation
 * bar); a long press lays bar and menu out together (`layoutMessageMenu`).
 */
export function layoutMessageOverlay({
  target,
  isMenu,
  canReact,
  actions,
  minTop,
  bottomLimit,
}: MessageOverlayLayoutInput): MessageOverlayLayout {
  const barWidth = Math.min(
    MESSAGE_REACTION_EMOJIS.length * MESSAGE_OVERLAY_SLOT + MESSAGE_OVERLAY_BAR_PADDING * 2,
    target.rootWidth - SIDE_INSET * 2,
  );
  const preferredBarLeft = target.isOwn ? target.x + target.width - barWidth : target.x;
  const barLeft = Math.min(Math.max(SIDE_INSET, preferredBarLeft), target.rootWidth - SIDE_INSET - barWidth);
  const menuLayout = layoutMessageMenu({
    bubble: { x: target.x, y: target.y, width: target.width, height: target.height },
    rootWidth: target.rootWidth,
    rootHeight: target.rootHeight,
    minTop,
    bottomLimit,
    barHeight: MESSAGE_OVERLAY_BAR_HEIGHT,
    showBar: canReact,
    menuWidth: MESSAGE_ACTION_MENU_WIDTH,
    menuHeight: messageActionMenuHeight(actions),
    isOwn: target.isOwn,
    gap: GAP,
    sideInset: SIDE_INSET,
  });
  const tapbackAbove = target.y - GAP - MESSAGE_OVERLAY_BAR_HEIGHT;
  const tapbackTop = tapbackAbove >= minTop ? tapbackAbove : target.y + target.height + GAP;
  const horizontalOrigin = target.isOwn ? 'right' : 'left';

  return {
    barWidth,
    barLeft,
    barTop: isMenu ? menuLayout.barTop : tapbackTop,
    menuLeft: menuLayout.menuLeft,
    menuTop: menuLayout.menuTop,
    barTransformOrigin: `${horizontalOrigin} bottom`,
    menuTransformOrigin: `${horizontalOrigin} ${menuLayout.menuBelowBubble ? 'top' : 'bottom'}`,
    previewTransformOrigin: `${horizontalOrigin} center`,
    previewAlignItems: target.isOwn ? 'flex-end' : 'flex-start',
  };
}
