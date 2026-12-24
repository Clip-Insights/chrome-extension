import { createRoot, type Root } from 'react-dom/client';
import { isolateKeyboard } from '@/core/keyboard/isolateKeyboard';
import { prepareStorage } from '@/core/storage/repository';
import type { PlatformAdapter, VideoContext } from '@/core/platform/types';
import { App } from '@/ui/App';
import { registerPanelFonts } from '@/ui/fonts';
import styles from '@/ui/styles.css?inline';

const HOST_ID = 'clip-insights-host';

let host: HTMLElement | null = null;
let root: Root | null = null;
let releaseKeyboard: (() => void) | null = null;

export function mountPanel(target: Element, adapter: PlatformAdapter, ctx: VideoContext): void {
  unmountPanel();
  void registerPanelFonts();

  host = document.createElement('div');
  host.id = HOST_ID;
  host.style.display = 'block';
  host.style.marginBottom = '24px';
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = styles;
  shadow.appendChild(style);

  const container = document.createElement('div');
  shadow.appendChild(container);

  target.prepend(host);

  releaseKeyboard = isolateKeyboard(shadow);

  void prepareStorage(adapter.id).catch(() => undefined);

  root = createRoot(container);
  root.render(<App key={ctx.contentId} adapter={adapter} ctx={ctx} />);
}

export function unmountPanel(): void {
  releaseKeyboard?.();
  releaseKeyboard = null;
  root?.unmount();
  root = null;
  host?.remove();
  host = null;
}
