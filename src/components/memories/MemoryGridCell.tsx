import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
// Expo Router's native zoom source (what Link.AppleZoom renders), driven by our own identifier.
import { LinkZoomTransitionSource } from 'expo-router/build/link/preview/native';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useMotionEnabled } from '../../theme/motion';
import { typography } from '../../theme/typography';
import { AppIcon } from '../ui/app-icon';
import { formatMemoryDuration, type MemoryEntry } from '../../lib/memories';
import { loadMemoryThumbnail } from '../../services/memoriesStore';
import {
  MEMORIES_ZOOM_SOURCE_ID,
  getMemoriesZoomFocus,
  subscribeMemoriesZoomFocus,
} from '../../lib/memoriesZoom';

type MemoryGridCellProps = {
  entry: MemoryEntry;
  size: number;
  accessibilityLabel: string;
  /** Selection mode: a tap toggles `selected` instead of opening the memory. */
  selecting?: boolean;
  selected?: boolean;
  onPress: (entry: MemoryEntry) => void;
};

/**
 * One square of the album grid: the decrypted thumbnail lives in memory only (data URI). Opening
 * it zooms the square into the viewer and back (iOS 18+ zoom transition, like Photos).
 */
export function MemoryGridCell({
  entry,
  size,
  accessibilityLabel,
  selecting = false,
  selected = false,
  onPress,
}: MemoryGridCellProps) {
  const { colors } = useAppTheme();
  const motionEnabled = useMotionEnabled();
  // Keyed by id: FlashList recycles this component for another memory.
  const [thumbnail, setThumbnail] = useState<{ id: string; uri: string | null } | null>(null);

  useEffect(() => {
    let active = true;
    void loadMemoryThumbnail(entry)
      .catch(() => null)
      .then((uri) => {
        if (active) setThumbnail({ id: entry.id, uri });
      });
    return () => {
      active = false;
    };
  }, [entry]);

  const uri = thumbnail?.id === entry.id ? thumbnail.uri : null;
  // Only the cell of the memory on screen in the viewer is the zoom source (see memoriesZoom).
  const zoomSource =
    useSyncExternalStore(subscribeMemoriesZoomFocus, getMemoriesZoomFocus) === entry.id;
  const duration = entry.mediaType === 'video' ? formatMemoryDuration(entry.durationMs) : null;

  return (
    <LinkZoomTransitionSource identifier={zoomSource ? MEMORIES_ZOOM_SOURCE_ID : ''} animateAspectRatioChange>
      <Pressable
        collapsable={false}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={selecting ? { selected } : undefined}
        onPress={() => onPress(entry)}
        style={({ pressed }) => [
          styles.cell,
          { width: size, height: size, backgroundColor: colors.secondarySystemBackground },
          pressed ? styles.pressed : null,
        ]}>
        {uri ? (
          <Image
            source={{ uri }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            // Decrypted pixels must never reach expo-image's disk cache.
            cachePolicy="none"
            transition={motionEnabled ? 120 : 0}
            accessible={false}
          />
        ) : (
          <View style={styles.placeholder}>
            <AppIcon
              name={entry.mediaType === 'video' ? 'statusVideoOpened' : 'statusPhotoOpened'}
              size={20}
              color={colors.tertiaryLabel}
            />
          </View>
        )}
        {entry.mediaType === 'video' ? (
          <View style={styles.videoBadge} pointerEvents="none">
            <AppIcon name="playFill" size={11} color={colors.cameraControlTint} />
            {duration ? (
              <Text
                style={[
                  styles.duration,
                  { color: colors.cameraControlTint, textShadowColor: colors.cinemaScrim },
                ]}>
                {duration}
              </Text>
            ) : null}
          </View>
        ) : null}
        {selecting ? <SelectionMark selected={selected} /> : null}
      </Pressable>
    </LinkZoomTransitionSource>
  );
}

/** Photos-style mark: an empty ring that fills with the accent when the square is chosen. */
function SelectionMark({ selected }: { selected: boolean }) {
  const { colors } = useAppTheme();
  return (
    <View style={[styles.selectionLayer, selected ? { backgroundColor: colors.cinemaScrim } : null]} pointerEvents="none">
      <View style={[styles.selectionMark, selected ? { backgroundColor: colors.cameraControlTint } : null]}>
        <AppIcon
          name={selected ? 'checkCircleFill' : 'circle'}
          size={22}
          color={selected ? colors.accent : colors.cameraControlTint}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  cell: {
    borderRadius: 6,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  pressed: {
    opacity: 0.7,
  },
  placeholder: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoBadge: {
    position: 'absolute',
    left: 6,
    bottom: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  selectionLayer: {
    ...StyleSheet.absoluteFill,
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    padding: 5,
  },
  selectionMark: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  duration: {
    ...typography.caption,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    textShadowOffset: { width: 0, height: 0.5 },
    textShadowRadius: 2,
  },
});
