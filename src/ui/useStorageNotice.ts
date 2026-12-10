import { useEffect } from 'react';
import { storageMigration } from '@/core/storage/repository';
import { useToast } from '@/ui/toast/ToastContext';

export const MIGRATION_FAILED_MESSAGE =
  "Couldn't move your saved notes to Clip Insights' new storage. They are still safe in the old one; reload the page to try again.";

/**
 * Tell the user if moving their notes from the old youtube.com database failed
 * (ARCHITECTURE.md#notes-screenshots-and-storage). Nothing is lost: rows are
 * deleted from the old database only after the new one has stored them.
 */
export function useStorageNotice(): void {
  const { show } = useToast();
  useEffect(() => {
    let active = true;
    storageMigration().catch((error: unknown) => {
      console.error('Clip Insights: migrating saved notes failed', error);
      if (active) show(MIGRATION_FAILED_MESSAGE, 'error');
    });
    return () => {
      active = false;
    };
  }, [show]);
}
