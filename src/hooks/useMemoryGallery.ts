import { useEffect, useState } from 'react';
import { type MemoryEntry } from '../lib/memories';
import { moveMemoriesZoomFocus } from '../lib/memoriesZoom';
import { listMemories } from '../services/memoriesStore';

/**
 * The memories gallery opened on `memoryId`: every memory of the owner (grid order) and the page
 * on screen. `failed` when the list cannot be read or the memory is gone.
 */
export function useMemoryGallery(ownerId: string | null, memoryId: string | undefined) {
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (!ownerId || !memoryId) return;
    let active = true;
    listMemories(ownerId).then(
      (all) => {
        if (!active) return;
        const start = all.findIndex((item) => item.id === memoryId);
        if (start < 0) {
          setFailed(true);
          return;
        }
        setIndex(start);
        setEntries(all);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [memoryId, ownerId]);

  const entry = entries?.[index] ?? null;
  // Closing zooms into the grid cell of the memory now on screen, not the one first opened.
  const entryId = entry?.id ?? null;
  useEffect(() => {
    if (entryId) moveMemoriesZoomFocus(entryId);
  }, [entryId]);

  return { entries, setEntries, failed, index, setIndex, entry };
}
