import type { PlatformAdapter } from './types';

const adapters: PlatformAdapter[] = [];

export function registerPlatform(adapter: PlatformAdapter): void {
  if (adapters.some((a) => a.id === adapter.id)) return;
  adapters.push(adapter);
}

export function resolveAdapter(location: Location = window.location): PlatformAdapter | null {
  const url = new URL(location.href);
  return adapters.find((a) => a.matches(url)) ?? null;
}
