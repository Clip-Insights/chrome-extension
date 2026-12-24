import { useEffect } from 'react';
import { storageMigration } from '@/core/storage/repository';
import { useToast } from '@/ui/toast/ToastContext';

const MIGRATION_FAILED_MESSAGE =
  "Couldn't move your saved notes to Clip Insights' new storage. They are still safe in the old one; reload the page to try again.";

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
