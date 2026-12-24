const KEY_EVENTS = ['keydown', 'keyup', 'keypress'] as const;

export function isolateKeyboard(root: ShadowRoot): () => void {
  const stop = (event: Event): void => event.stopPropagation();
  KEY_EVENTS.forEach((type) => root.addEventListener(type, stop));
  return () => KEY_EVENTS.forEach((type) => root.removeEventListener(type, stop));
}
