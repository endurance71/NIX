import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import type { NixQueueItem } from '../lib/viewerScreenModel';

/**
 * Whether VoiceOver runs. Unknown (null) until the first query resolves: no auto-advance can
 * consume a slide in the meantime.
 */
export function useScreenReaderEnabled(): boolean | null {
  'use no memo';
  const [screenReaderEnabled, setScreenReaderEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let mounted = true;
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', (enabled) => {
      changed = true;
      setScreenReaderEnabled(enabled);
    });
    AccessibilityInfo.isScreenReaderEnabled()
      .then((enabled) => {
        if (mounted && !changed) setScreenReaderEnabled(enabled);
      })
      .catch(() => {
        if (mounted && !changed) setScreenReaderEnabled(false);
      });
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);
  return screenReaderEnabled;
}

type ViewerAnnouncementOptions = {
  screenReaderEnabled: boolean | null;
  imageReady: boolean;
  displayedNix: NixQueueItem | null;
  mediaAccessibilityLabel: string;
  viewerErrorMessage: string | null;
};

/** VoiceOver: say which NiX is on screen once it is ready, and every error state. */
export function useViewerAnnouncements({
  screenReaderEnabled,
  imageReady,
  displayedNix,
  mediaAccessibilityLabel,
  viewerErrorMessage,
}: ViewerAnnouncementOptions) {
  'use no memo';
  const announcedSlideRef = useRef<string | null>(null);
  useEffect(() => {
    if (!screenReaderEnabled || !imageReady || !displayedNix) return;
    if (announcedSlideRef.current === displayedNix.id) return;
    announcedSlideRef.current = displayedNix.id;
    AccessibilityInfo.announceForAccessibility(mediaAccessibilityLabel);
  }, [screenReaderEnabled, imageReady, displayedNix, mediaAccessibilityLabel]);

  useEffect(() => {
    if (viewerErrorMessage) AccessibilityInfo.announceForAccessibility(viewerErrorMessage);
  }, [viewerErrorMessage]);
}
