import { describe, expect, it } from 'vitest';
import { messageActionMenuHeight } from './chatMessageActionMenuMetrics';

describe('messageActionMenuHeight', () => {
  it('is zero without items', () => {
    expect(messageActionMenuHeight([])).toBe(0);
  });

  it('adds padding and one row per item', () => {
    expect(messageActionMenuHeight([{ section: 0 }])).toBe(8 * 2 + 44);
    expect(messageActionMenuHeight([{ section: 0 }, { section: 0 }, { section: 0 }])).toBe(8 * 2 + 3 * 44);
  });

  it('adds a break between consecutive sections only', () => {
    expect(
      messageActionMenuHeight([{ section: 0 }, { section: 0 }, { section: 1 }, { section: 2 }, { section: 2 }]),
    ).toBe(8 * 2 + 5 * 44 + 2 * 17);
  });
});
