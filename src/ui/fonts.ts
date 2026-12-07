/**
 * Registers Inter, the typeface shared with the website and web app, for the panel.
 *
 * Fonts must be registered on the document: an @font-face rule inside the
 * shadow root's stylesheet is ignored. The files are read as bytes from the
 * extension package and handed to the FontFace API, so the host page's
 * Content-Security-Policy (font-src) never applies to them. The family name is
 * unique so it cannot clash with a font the host page defines.
 */
export const PANEL_FONT_FAMILY = 'Clip Insights Inter';

const FACES = [
  { file: 'fonts/inter-regular.woff2', weight: '400' },
  { file: 'fonts/inter-semibold.woff2', weight: '600' },
  { file: 'fonts/inter-bold.woff2', weight: '700' },
] as const;

let registered: Promise<void> | null = null;

export function registerPanelFonts(): Promise<void> {
  registered ??= Promise.all(
    FACES.map(async ({ file, weight }) => {
      const response = await fetch(chrome.runtime.getURL(file));
      if (!response.ok) throw new Error(`Font ${file} failed to load (${response.status})`);
      const face = new FontFace(PANEL_FONT_FAMILY, await response.arrayBuffer(), { weight, style: 'normal', display: 'swap' });
      document.fonts.add(await face.load());
    }),
  ).then(
    () => undefined,
    // The panel stays usable on the system fallback fonts; allow a retry on the next mount.
    (error: unknown) => {
      registered = null;
      console.warn('[Clip Insights] Inter could not be loaded; using system fonts.', error);
    },
  );
  return registered;
}
