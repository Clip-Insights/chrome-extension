import { expect, test } from './fixtures';
import { addNote, contentIdOf, notes, openVideo } from './helpers';

test.afterEach(({ extensionErrors }) => {
  expect(extensionErrors, 'extension errors in the page or console').toEqual([]);
});

test('a page script cannot talk to the storage frame', async ({ page, serviceWorker }) => {
  await openVideo(page);
  await addNote(page, 'private note');
  await expect(notes(page)).toHaveCount(1);
  const contentId = await contentIdOf(serviceWorker);

  const answers = await page.evaluate(async (cid) => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[src*="storage-frame"]');
    if (!frame?.contentWindow) return ['no frame found'];
    const request = { id: 1, op: 'getTimeline', args: { platform: 'youtube', contentId: cid } };

    const attempt = (target: Window, first: unknown) =>
      new Promise<unknown>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (event) => resolve(event.data);
        setTimeout(() => resolve('no answer'), 3_000);
        target.postMessage({ type: 'clipinsights:storage-connect' }, '*', [channel.port2]);
        channel.port1.postMessage(first);
        channel.port1.postMessage({ ...request, id: 2 });
      });

    const results: unknown[] = [];
    results.push(await attempt(frame.contentWindow, request));
    results.push(await attempt(frame.contentWindow, { type: 'clipinsights:storage-hello', nonce: '0'.repeat(64) }));
    const own = document.createElement('iframe');
    own.src = frame.src;
    own.style.display = 'none';
    await new Promise((resolve) => {
      own.onload = resolve;
      document.body.appendChild(own);
    });
    results.push(await attempt(own.contentWindow!, { type: 'clipinsights:storage-hello', nonce: '' }));
    own.remove();
    return results;
  }, contentId);

  expect(answers).toEqual(['no answer', 'no answer', 'no answer']);

  await addNote(page, 'still works');
  await expect(notes(page)).toHaveCount(2);
});

test('the storage frame is loaded from a per-session dynamic URL', async ({ page, extensionId }) => {
  await openVideo(page);
  const src = await page.locator('iframe[src*="storage-frame"]').getAttribute('src');
  expect(src).toMatch(/^chrome-extension:\/\/[0-9a-f-]+\/src\/storage-frame\/index\.html$/);
  expect(src, 'not the static extension ID').not.toContain(extensionId);
});
