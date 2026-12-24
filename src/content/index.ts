import '@/platforms';
import { resolveAdapter } from '@/core/platform/registry';
import { pollFor } from '@/core/dom';
import { mountPanel, unmountPanel } from './mount';

function start(): void {
  const adapter = resolveAdapter();
  if (!adapter) return;

  let mountedContentId: string | null = null;

  const sync = async (): Promise<void> => {
    if (!adapter.isContentPage()) {
      unmountPanel();
      mountedContentId = null;
      return;
    }

    const ctx = adapter.getVideoContext();
    if (ctx.contentId === mountedContentId) return;

    const target = await pollFor(() => adapter.getInjectionTarget());
    if (!target || !adapter.isContentPage() || adapter.getVideoContext().contentId !== ctx.contentId) return;

    mountedContentId = ctx.contentId;
    mountPanel(target, adapter, ctx);
  };

  adapter.watchNavigation(() => void sync());
  void sync();
}

start();
