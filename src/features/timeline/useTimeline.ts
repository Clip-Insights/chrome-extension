import { useCallback, useEffect, useState } from 'react';
import { captureFrame } from '@/core/screenshot/capture';
import { getPlanInfo } from '@/core/limits/limitService';
import { countOfType } from '@/core/timeline';
import {
  deleteAllForContent,
  deleteNote,
  deleteScreenshotById,
  getTimeline,
  onRemoteChange,
  refreshFromServer,
  saveNote,
  saveScreenshot,
  schedulePurge,
  updateNote,
} from '@/core/storage/repository';
import type { TimelineItem } from '@/core/types';
import { useToast } from '@/ui/toast/ToastContext';
import { usePlatform } from '@/ui/PlatformContext';

const STORAGE_FULL_MESSAGE =
  "Couldn't save — your browser storage may be full. Clear old notes/screenshots and try again.";
const LOAD_FAILED_MESSAGE = "Couldn't load your notes for this video. Reload the page to try again.";
const CHANGE_FAILED_MESSAGE = "Couldn't save that change. Reload the page to try again.";

function insertSorted(items: TimelineItem[], item: TimelineItem): TimelineItem[] {
  return [...items, item].sort((a, b) => a.data.videoTimestamp - b.data.videoTimestamp);
}

export interface UseTimeline {
  items: TimelineItem[];
  /** Per-plan cap on a single note's length, for the composer's live enforcement. */
  maxNoteChars: number;
  addNote: (text: string) => Promise<void>;
  addScreenshot: () => Promise<void>;
  removeNote: (id: number) => Promise<void>;
  removeScreenshot: (id: number) => Promise<void>;
  editNote: (id: number, text: string) => Promise<void>;
  clearAll: () => Promise<void>;
  /** Jump the video to a timestamp (clicking a note/screenshot time badge). */
  seekTo: (seconds: number) => void;
}

export function useTimeline(): UseTimeline {
  const { adapter, ctx } = usePlatform();
  const { show } = useToast();
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [maxNoteChars, setMaxNoteChars] = useState(0);

  useEffect(() => {
    let current = true;
    const load = () =>
      getTimeline(ctx.contentId).then(
        (loaded) => current && setItems(loaded),
        (error: unknown) => {
          console.error('Failed to load the timeline', error);
          show(LOAD_FAILED_MESSAGE, 'error');
        },
      );
    // Local first, then whatever the server adds (paid plans) or images it restores.
    void load().then(() => refreshFromServer(ctx.contentId));
    const unsubscribe = onRemoteChange((contentId) => {
      if (contentId === ctx.contentId) void load();
    });
    void getPlanInfo().then((info) => setMaxNoteChars(info.limits.max_note_chars));
    return () => {
      current = false;
      unsubscribe();
    };
  }, [ctx.contentId, show]);

  // Retention cleanup: at most once a day, when idle (ARCHITECTURE.md#notes-screenshots-and-storage).
  useEffect(() => schedulePurge(), []);

  const addNote = useCallback(
    async (text: string) => {
      const video = adapter.getVideoElement();
      if (!video) {
        show('No video found on this page.', 'error');
        return;
      }
      const { limits } = await getPlanInfo();
      if (countOfType(items, 'note') >= limits.max_notes_per_video) {
        show(`Note limit (${limits.max_notes_per_video}) reached for this video on your plan.`, 'error');
        return;
      }
      // The composer already trims to the plan limit; this is the safety net.
      const capped = limits.max_note_chars > 0 ? text.slice(0, limits.max_note_chars) : text;
      try {
        const note = await saveNote(capped, video.currentTime, ctx.contentId);
        setItems((prev) => insertSorted(prev, { type: 'note', data: note }));
      } catch (error) {
        // Never fail silently: a rejected write (e.g. browser storage full) would
        // otherwise just drop the note with no feedback. Rethrow so the composer
        // keeps the user's text for a retry.
        console.error('Failed to save note', error);
        show(STORAGE_FULL_MESSAGE, 'error');
        throw error;
      }
    },
    [adapter, ctx.contentId, items, show],
  );

  const addScreenshot = useCallback(async () => {
    const { limits } = await getPlanInfo();
    if (countOfType(items, 'screenshot') >= limits.max_screenshots_per_video) {
      show(`Screenshot limit (${limits.max_screenshots_per_video}) reached for this video on your plan.`, 'error');
      return;
    }
    const video = adapter.getVideoElement();
    if (!video) {
      show('No video found on this page.', 'error');
      return;
    }
    try {
      const { time, ...frame } = await captureFrame(video);
      const shot = await saveScreenshot(frame, time, ctx.contentId);
      setItems((prev) => insertSorted(prev, { type: 'screenshot', data: shot }));
    } catch (error) {
      console.error('Failed to save screenshot', error);
      show(STORAGE_FULL_MESSAGE, 'error');
    }
  }, [adapter, ctx.contentId, items, show]);

  /** Run a storage change; on failure keep the list as it is and tell the user. */
  const change = useCallback(
    async (label: string, write: () => Promise<void>, apply: () => void) => {
      try {
        await write();
        apply();
      } catch (error) {
        console.error(`Failed to ${label}`, error);
        show(CHANGE_FAILED_MESSAGE, 'error');
      }
    },
    [show],
  );

  const removeNote = useCallback(
    (id: number) =>
      change('delete note', () => deleteNote(id), () =>
        setItems((prev) => prev.filter((i) => !(i.type === 'note' && i.data.id === id))),
      ),
    [change],
  );

  const removeScreenshot = useCallback(
    (id: number) =>
      change('delete screenshot', () => deleteScreenshotById(id), () =>
        setItems((prev) => prev.filter((i) => !(i.type === 'screenshot' && i.data.id === id))),
      ),
    [change],
  );

  const editNote = useCallback(
    (id: number, text: string) =>
      change('edit note', () => updateNote(id, { text }), () =>
        setItems((prev) =>
          prev.map((i) => (i.type === 'note' && i.data.id === id ? { type: 'note', data: { ...i.data, text } } : i)),
        ),
      ),
    [change],
  );

  const clearAll = useCallback(
    () => change('clear notes', () => deleteAllForContent(ctx.contentId), () => setItems([])),
    [change, ctx.contentId],
  );

  const seekTo = useCallback(
    (seconds: number) => {
      const video = adapter.getVideoElement();
      if (!video) {
        show('No video found on this page.', 'error');
        return;
      }
      video.currentTime = seconds;
    },
    [adapter, show],
  );

  return { items, maxNoteChars, addNote, addScreenshot, removeNote, removeScreenshot, editNote, clearAll, seekTo };
}
