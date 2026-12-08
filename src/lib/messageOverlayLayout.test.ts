import { describe, expect, it } from 'vitest';
import { MESSAGE_REACTION_EMOJIS } from '../types/database.types';
import { layoutMessageMenu } from './chatMessageMenuLayout';
import {
  MESSAGE_OVERLAY_BAR_HEIGHT,
  layoutMessageOverlay,
  type MessageOverlayLayoutInput,
} from './messageOverlayLayout';

const fullBarWidth = MESSAGE_REACTION_EMOJIS.length * 50 + 16;

const base: MessageOverlayLayoutInput = {
  target: { isOwn: true, x: 200, y: 400, width: 160, height: 40, rootWidth: 393, rootHeight: 852 },
  isMenu: false,
  canReact: true,
  actions: [],
  minTop: 100,
  bottomLimit: 34,
};

describe('layoutMessageOverlay', () => {
  it('sizes the bar for every emoji, capped by the screen insets', () => {
    expect(layoutMessageOverlay(base).barWidth).toBe(Math.min(fullBarWidth, 393 - 24));
    expect(
      layoutMessageOverlay({ ...base, target: { ...base.target, rootWidth: 200 } }).barWidth,
    ).toBe(200 - 24);
  });

  it('aligns the bar with the bubble edge on its own side, kept inside the insets', () => {
    const own = layoutMessageOverlay(base);
    expect(own.barLeft).toBe(Math.min(Math.max(12, 360 - own.barWidth), 393 - 12 - own.barWidth));
    const peer = layoutMessageOverlay({ ...base, target: { ...base.target, isOwn: false, x: 16 } });
    expect(peer.barLeft).toBe(16);
  });

  it('puts the Tapback bar above the bubble, or below it under the navigation bar', () => {
    expect(layoutMessageOverlay(base).barTop).toBe(400 - 8 - MESSAGE_OVERLAY_BAR_HEIGHT);
    const nearTop = layoutMessageOverlay({ ...base, target: { ...base.target, y: 120 } });
    expect(nearTop.barTop).toBe(120 + 40 + 8);
  });

  it('uses the shared menu layout in menu mode', () => {
    const actions = [{ section: 0 }, { section: 1 }];
    const layout = layoutMessageOverlay({ ...base, isMenu: true, actions });
    const menu = layoutMessageMenu({
      bubble: { x: 200, y: 400, width: 160, height: 40 },
      rootWidth: 393,
      rootHeight: 852,
      minTop: 100,
      bottomLimit: 34,
      barHeight: MESSAGE_OVERLAY_BAR_HEIGHT,
      showBar: true,
      menuWidth: 236,
      menuHeight: 8 * 2 + 2 * 44 + 17,
      isOwn: true,
      gap: 8,
      sideInset: 12,
    });
    expect(layout).toMatchObject({ barTop: menu.barTop, menuTop: menu.menuTop, menuLeft: menu.menuLeft });
    expect(layout.menuTransformOrigin).toBe(`right ${menu.menuBelowBubble ? 'top' : 'bottom'}`);
  });

  it('grows everything from the bubble side', () => {
    expect(layoutMessageOverlay(base)).toMatchObject({
      barTransformOrigin: 'right bottom',
      previewTransformOrigin: 'right center',
      previewAlignItems: 'flex-end',
    });
    const peer = layoutMessageOverlay({ ...base, isMenu: true, target: { ...base.target, isOwn: false } });
    expect(peer).toMatchObject({
      barTransformOrigin: 'left bottom',
      previewTransformOrigin: 'left center',
      previewAlignItems: 'flex-start',
    });
  });
});
