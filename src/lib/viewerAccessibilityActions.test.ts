import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { viewerAccessibilityActions } from './viewerAccessibilityActions';

const t = ((key: string) => key) as unknown as TFunction;

const base = {
  isLastSlide: false,
  userPaused: false,
  isVideoSlide: false,
  soundOn: false,
  safetyAvailable: false,
  canSave: false,
  saveLabel: 'media.saveToGalleryA11y',
  canReply: false,
  t,
};

describe('viewerAccessibilityActions', () => {
  it('always offers next, pause, restart and close', () => {
    expect(viewerAccessibilityActions(base)).toEqual([
      { name: 'activate', label: 'viewer.nextSegment' },
      { name: 'next', label: 'viewer.nextSegment' },
      { name: 'togglePause', label: 'viewer.pause' },
      { name: 'restart', label: 'viewer.restartSlide' },
      { name: 'close', label: 'viewer.close' },
    ]);
  });

  it('closes after the last slide and offers resume while paused', () => {
    const actions = viewerAccessibilityActions({ ...base, isLastSlide: true, userPaused: true });
    expect(actions.slice(0, 3).map((action) => action.label)).toEqual([
      'viewer.close',
      'viewer.close',
      'viewer.resume',
    ]);
  });

  it('adds the optional actions in rotor order', () => {
    const actions = viewerAccessibilityActions({
      ...base,
      isVideoSlide: true,
      soundOn: true,
      safetyAvailable: true,
      canSave: true,
      canReply: true,
    });
    expect(actions.map((action) => action.name)).toEqual([
      'activate',
      'next',
      'togglePause',
      'restart',
      'sound',
      'report',
      'save',
      'replyWithNix',
      'close',
    ]);
    expect(actions.find((action) => action.name === 'sound')?.label).toBe('viewer.soundOff');
    expect(actions.find((action) => action.name === 'save')?.label).toBe('media.saveToGalleryA11y');
  });
});
