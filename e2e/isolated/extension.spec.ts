import {
  compareExtensionVersions,
  expect,
  nextTestExtensionVersion,
  openSyntheticWatchPage,
  signInViaPanel,
  test,
  triggerSyncAlarm,
} from './fixtures';
import {
  PUBLISHED_STORE_EXTENSION_ID,
  UNPACKED_DEV_EXTENSION_ID,
  UNPACKED_DEV_MANIFEST_KEY,
} from '../../scripts/unpacked-dev-identity.mjs';
import packageJson from '../../package.json' with { type: 'json' };
import { CLIP_DB_SCHEMAS } from '../../src/core/storage/testing/clipDbSchemas';
import { addNote, notes, readAll, storageGet, syncFields, toasts } from '../helpers';
import {
  createDeferred,
  DEFAULT_PRODUCTION_CORS_ORIGINS,
  makeSyntheticJwt,
  SYNTHETIC_API_ORIGIN,
  SYNTHETIC_EMAIL,
  SYNTHETIC_PASSWORD,
  SYNTHETIC_USER_ID,
  SYNTHETIC_VIDEO_URL,
  type SyntheticPushItem,
  type SyntheticPushResult,
  type SyntheticServerItem,
} from './mockServer';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SYNC_STATE_KEY = 'clipinsights_syncState';
const STORAGE_NONCE_KEY = 'clipinsights_storageNonce';
const ACCESS_TOKEN_KEY = 'clipinsights_accessToken';
const REFRESH_TOKEN_KEY = 'clipinsights_refreshToken';

function expectPanelHeight(metrics: { panelHeight: number; panelHeightVar: string }): void {
  expect(metrics.panelHeightVar, '--ci-panel-height resolves to a pixel length').toMatch(/^\d+(\.\d+)?px$/);
  const expected = Math.round(Number.parseFloat(metrics.panelHeightVar));
  expect(expected).toBeGreaterThan(0);
  expect(metrics.panelHeight).toBe(expected);
}

test.afterEach(({ extensionErrors, network }) => {
  expect(extensionErrors, 'zero extension console or uncaught page errors').toEqual([]);
  expect(network.unexpectedRequests, 'zero unexpected outbound network requests').toEqual([]);
});

test('1. note capture through the real UI lands in ClipInsightsDB visible to the service worker', async ({
  page,
  serviceWorker,
  extensionId,
}) => {
  const manifest = await serviceWorker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.content_scripts?.map((cs) => cs.matches)).toEqual([['https://www.youtube.com/*']]);
  expect(manifest.permissions).toEqual(['identity', 'storage', 'unlimitedStorage', 'alarms']);

  await openSyntheticWatchPage(page);

  const frameSrc = await page.locator('iframe[src*="storage-frame"]').getAttribute('src');
  expect(frameSrc).toMatch(/^chrome-extension:\/\/[0-9a-f-]+\/src\/storage-frame\/index\.html$/);
  expect(frameSrc).not.toContain(extensionId);

  const noteText = 'Offline isolated note shared with service worker';
  await addNote(page, noteText);
  await expect(notes(page)).toHaveText([noteText]);

  const storedNotes = await readAll(serviceWorker, 'notes');
  expect(storedNotes).toHaveLength(1);
  expect(storedNotes[0]).toMatchObject({
    text: noteText,
    platform: 'youtube',
    contentId: SYNTHETIC_VIDEO_URL,
    syncStatus: 'local',
    deleted: false,
  });
  expect(storedNotes[0].clientId).toMatch(UUID_V4);
  expect(storedNotes[0].updatedAt).toBe(storedNotes[0].createdAt);
  expect(storedNotes[0].lastAccessedAt).toBe(storedNotes[0].createdAt);
});

test('2. pending note survives a simulated extension update and service worker restart', async ({
  page,
  serviceWorker,
  network,
  simulateExtensionUpdate,
}) => {
  await openSyntheticWatchPage(page);
  await signInViaPanel(page);
  await expect(page.locator('#clipinsights__loginBtn > span').first()).toHaveText('Settings');

  await expect
    .poll(async () => ((await storageGet(serviceWorker, SYNC_STATE_KEY)) as { mode?: string } | undefined)?.mode)
    .toBe('enabled');

  const pushArrivedAfterUpdate = createDeferred<void>();
  let isAfterUpdate = false;
  const heldPush = network.trackDeferred(createDeferred<{ results: SyntheticPushResult[] }>(), { results: [] });
  network.pushHandler = () => {
    if (isAfterUpdate) pushArrivedAfterUpdate.resolve();
    return heldPush.promise;
  };
  const contentFetchedAfterUpdate = createDeferred<void>();
  network.contentHandler = () => {
    if (isAfterUpdate) contentFetchedAfterUpdate.resolve();
    return { items: [] };
  };
  const changesFetchedAfterUpdate = createDeferred<void>();
  network.changesHandler = () => {
    if (isAfterUpdate) changesFetchedAfterUpdate.resolve();
    return { items: [], next_cursor: 'cursor-after-update', has_more: false };
  };

  const pendingNoteText = 'Unsynced pending note survives extension update';
  await addNote(page, pendingNoteText);
  await expect(notes(page)).toHaveText([pendingNoteText]);

  const [beforeUpdateNote] = await readAll(serviceWorker, 'notes');
  expect(beforeUpdateNote).toMatchObject({
    text: pendingNoteText,
    contentId: SYNTHETIC_VIDEO_URL,
    syncStatus: 'pending',
    deleted: false,
  });

  const beforeUpdate = await serviceWorker.evaluate(
    async ({ nonceKey, accessKey, refreshKey }) => {
      (globalThis as Record<string, unknown>).__e3UpdateMarker = 'v1';
      const [session, local] = await Promise.all([
        chrome.storage.session.get(nonceKey),
        chrome.storage.local.get([accessKey, refreshKey]),
      ]);
      return {
        version: chrome.runtime.getManifest().version,
        nonce: session[nonceKey] as string | undefined,
        accessToken: local[accessKey] as string | undefined,
        refreshToken: local[refreshKey] as string | undefined,
      };
    },
    { nonceKey: STORAGE_NONCE_KEY, accessKey: ACCESS_TOKEN_KEY, refreshKey: REFRESH_TOKEN_KEY },
  );
  expect(beforeUpdate.version).toBe(packageJson.version);
  expect(beforeUpdate.nonce).toBeTruthy();
  expect(beforeUpdate.accessToken).toBeTruthy();
  expect(beforeUpdate.refreshToken).toBeTruthy();

  const nextVersion = nextTestExtensionVersion(beforeUpdate.version);
  expect(compareExtensionVersions(nextVersion, beforeUpdate.version)).toBeGreaterThan(0);

  isAfterUpdate = true;
  const updatedWorker = await simulateExtensionUpdate(nextVersion);
  await pushArrivedAfterUpdate.promise;

  const afterWorkerState = await updatedWorker.evaluate(
    async ({ accessKey, refreshKey }) => {
      const local = await chrome.storage.local.get([accessKey, refreshKey]);
      return {
        version: chrome.runtime.getManifest().version,
        marker: (globalThis as Record<string, unknown>).__e3UpdateMarker ?? null,
        accessToken: local[accessKey] as string | undefined,
        refreshToken: local[refreshKey] as string | undefined,
      };
    },
    { accessKey: ACCESS_TOKEN_KEY, refreshKey: REFRESH_TOKEN_KEY },
  );
  expect(afterWorkerState.version).toBe(nextVersion);
  expect(compareExtensionVersions(afterWorkerState.version, beforeUpdate.version)).toBeGreaterThan(0);
  expect(afterWorkerState.marker).toBeNull();
  expect(afterWorkerState.accessToken).toBe(beforeUpdate.accessToken);
  expect(afterWorkerState.refreshToken).toBe(beforeUpdate.refreshToken);
  expect(((await storageGet(updatedWorker, SYNC_STATE_KEY)) as { mode?: string } | undefined)?.mode).toBe('enabled');

  await openSyntheticWatchPage(page);
  await expect(page.locator('#clipinsights__loginBtn > span').first()).toHaveText('Settings');
  await expect(notes(page)).toHaveText([pendingNoteText]);

  const nonceAfter = await updatedWorker.evaluate(
    async (nonceKey) => (await chrome.storage.session.get(nonceKey))[nonceKey] as string | undefined,
    STORAGE_NONCE_KEY,
  );
  expect(nonceAfter).toBeTruthy();
  expect(nonceAfter).not.toBe(beforeUpdate.nonce);

  const afterUpdateNotes = await readAll(updatedWorker, 'notes');
  expect(afterUpdateNotes).toHaveLength(1);
  expect(afterUpdateNotes[0]).toMatchObject({
    clientId: beforeUpdateNote.clientId,
    text: pendingNoteText,
    contentId: SYNTHETIC_VIDEO_URL,
    createdAt: beforeUpdateNote.createdAt,
    updatedAt: beforeUpdateNote.updatedAt,
    syncStatus: 'pending',
    deleted: false,
  });

  await contentFetchedAfterUpdate.promise;
  heldPush.resolve({
    results: [
      {
        type: 'note',
        client_id: String(beforeUpdateNote.clientId),
        content_id: SYNTHETIC_VIDEO_URL,
        status: 'applied',
        item: {
          type: 'note',
          client_id: String(beforeUpdateNote.clientId),
          platform: 'youtube',
          content_id: SYNTHETIC_VIDEO_URL,
          text: pendingNoteText,
          video_timestamp: Number(beforeUpdateNote.videoTimestamp ?? 0),
          created_at: Number(beforeUpdateNote.createdAt),
          updated_at: Number(beforeUpdateNote.updatedAt),
          deleted: false,
        },
      },
    ],
  });

  await changesFetchedAfterUpdate.promise;
  await expect
    .poll(async () => ((await storageGet(updatedWorker, SYNC_STATE_KEY)) as { cursor?: string | null } | undefined)?.cursor)
    .toBe('cursor-after-update');
  expect(await readAll(updatedWorker, 'notes')).toHaveLength(1);
  expect((await readAll(updatedWorker, 'notes'))[0]?.syncStatus).toBe('synced');
  await expect(notes(page)).toHaveText([pendingNoteText]);
});

test('3. failed chat stream renders partial answer and error visibly separate', async ({ page, network }) => {
  await openSyntheticWatchPage(page);
  await signInViaPanel(page);
  await expect(page.locator('#clipinsights__loginBtn > span').first()).toHaveText('Settings');

  network.chatHandler = () => ({
    status: 200,
    contentType: 'text/event-stream; charset=utf-8',
    body: 'data: "Partial answer"\n\ndata: Error: Something went wrong\n\n',
  });

  await page.locator('#clipinsights__chatBtn').click();
  await expect(page.locator('#clipinsights__chatContainer')).toBeVisible();
  await expect(page.locator('#clipinsights__contextTime')).toHaveText('Full video context');
  await expect(page.locator('#clipinsights__limitCount')).toHaveText('50');

  await page.locator('#clipinsights__chatInput').fill('Summarize the first topic');
  await page.locator('#clipinsights__sendChatBtn').click();

  const botMessage = page.locator('.clipinsights__message.clipinsights__bot').last();
  await expect(botMessage).toHaveAttribute('data-status', 'interrupted');
  await expect(botMessage).toHaveClass(/clipinsights__message--interrupted/);

  const answerBody = botMessage.locator('.clipinsights__md');
  await expect(answerBody).toBeVisible();
  await expect(answerBody).toHaveText('Partial answer');
  await expect(answerBody).not.toContainText('Something went wrong');
  await expect(answerBody).not.toContainText('Error');

  const errorAlert = botMessage.locator('.clipinsights__messageError[role="alert"]');
  await expect(errorAlert).toBeVisible();
  await expect(errorAlert).toHaveText('Response interrupted — Something went wrong');
  const errorToast = toasts(page).filter({ hasText: 'Something went wrong' });
  await expect(errorToast).toHaveCount(1);
  await errorToast.click();
  await expect(errorToast).toHaveCount(0);

  let followUpHistory: unknown = null;
  network.chatHandler = (body) => {
    followUpHistory = body.chat_history;
    return {
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: 'data: "Recovered answer"\n\ndata: [DONE]\n\n',
    };
  };

  await page.locator('#clipinsights__chatInput').fill('Try again please');
  await page.locator('#clipinsights__sendChatBtn').click();

  const secondBotMessage = page.locator('.clipinsights__message.clipinsights__bot').nth(1);
  await expect(secondBotMessage).toHaveAttribute('data-status', 'complete');
  await expect(secondBotMessage.locator('.clipinsights__md')).toHaveText('Recovered answer');
  expect(followUpHistory).toEqual([{ role: 'user', content: 'Summarize the first topic' }]);
});

test('4. stale sync acknowledgement and older server item preserve a newer pending edit', async ({
  page,
  serviceWorker,
  network,
}) => {
  await openSyntheticWatchPage(page);
  await signInViaPanel(page);
  await expect(page.locator('#clipinsights__loginBtn > span').first()).toHaveText('Settings');

  await expect
    .poll(async () => ((await storageGet(serviceWorker, SYNC_STATE_KEY)) as { mode?: string } | undefined)?.mode)
    .toBe('enabled');

  const revAPushReceived = createDeferred<SyntheticPushItem>();
  const revAPushRelease = network.trackDeferred(createDeferred<{ results: SyntheticPushResult[] }>(), { results: [] });
  const revBPushReceived = createDeferred<SyntheticPushItem>();
  const revBPushRelease = network.trackDeferred(createDeferred<{ results: SyntheticPushResult[] }>(), { results: [] });
  let pushCallCount = 0;

  network.pushHandler = async (items) => {
    pushCallCount += 1;
    const noteItem = items.find((i) => i.type === 'note');
    if (pushCallCount === 1 && noteItem) {
      revAPushReceived.resolve(noteItem);
      return revAPushRelease.promise;
    }
    if (noteItem) {
      revBPushReceived.resolve(noteItem);
    }
    return revBPushRelease.promise;
  };

  await addNote(page, 'Revision A original');
  await expect(notes(page)).toHaveText(['Revision A original']);
  await triggerSyncAlarm(serviceWorker);

  const pushedRevA = await revAPushReceived.promise;
  expect(pushedRevA.text).toBe('Revision A original');
  expect(pushedRevA.client_id).toMatch(UUID_V4);

  await page.waitForTimeout(25);
  await page.locator('.clipinsights__note-menu-btn').first().click();
  await page.locator('.clipinsights__note-menu-dropdown button', { hasText: 'Edit' }).click();
  const editBox = page.locator('.clipinsights__note-edit');
  await expect(editBox).toBeVisible();
  await editBox.fill('Revision B newer local edit');
  await editBox.press('Enter');

  await expect(notes(page)).toHaveText(['Revision B newer local edit']);
  await expect
    .poll(async () => {
      const [row] = await readAll(serviceWorker, 'notes');
      return {
        text: row?.text,
        syncStatus: row?.syncStatus,
        newer: typeof row?.updatedAt === 'number' && row.updatedAt > pushedRevA.updated_at,
      };
    })
    .toEqual({ text: 'Revision B newer local edit', syncStatus: 'pending', newer: true });

  const staleServerNote: SyntheticServerItem = {
    type: 'note',
    client_id: String(pushedRevA.client_id),
    platform: 'youtube',
    content_id: SYNTHETIC_VIDEO_URL,
    text: 'Revision A original',
    video_timestamp: pushedRevA.video_timestamp ?? 0,
    created_at: pushedRevA.created_at ?? pushedRevA.updated_at,
    updated_at: pushedRevA.updated_at,
    deleted: false,
  };

  const changesPolled = createDeferred<void>();
  network.changesHandler = () => {
    changesPolled.resolve();
    return { items: [staleServerNote], next_cursor: 'cursor-stale-a', has_more: false };
  };

  const contentFetchedAfterReload = createDeferred<void>();
  network.contentHandler = () => {
    contentFetchedAfterReload.resolve();
    return { items: [staleServerNote] };
  };

  revAPushRelease.resolve({
    results: [
      {
        type: 'note',
        client_id: staleServerNote.client_id,
        content_id: staleServerNote.content_id,
        status: 'applied',
        item: staleServerNote,
      },
    ],
  });

  await changesPolled.promise;
  await expect
    .poll(async () => ((await storageGet(serviceWorker, SYNC_STATE_KEY)) as { cursor?: string | null } | undefined)?.cursor)
    .toBe('cursor-stale-a');

  const rowsAfterStalePull = await readAll(serviceWorker, 'notes');
  expect(rowsAfterStalePull).toHaveLength(1);
  expect(rowsAfterStalePull[0]).toMatchObject({
    clientId: staleServerNote.client_id,
    text: 'Revision B newer local edit',
    syncStatus: 'pending',
    deleted: false,
  });

  await openSyntheticWatchPage(page);
  await contentFetchedAfterReload.promise;
  await expect(notes(page)).toHaveText(['Revision B newer local edit']);

  const rowsAfterReload = await readAll(serviceWorker, 'notes');
  expect(rowsAfterReload).toHaveLength(1);
  expect(rowsAfterReload[0]).toMatchObject({
    clientId: staleServerNote.client_id,
    text: 'Revision B newer local edit',
    syncStatus: 'pending',
    deleted: false,
  });

  await triggerSyncAlarm(serviceWorker);
  const pushedRevB = await revBPushReceived.promise;
  expect(pushedRevB.text).toBe('Revision B newer local edit');
  expect(pushedRevB.updated_at).toBeGreaterThan(pushedRevA.updated_at);

  revBPushRelease.resolve({
    results: [
      {
        type: 'note',
        client_id: staleServerNote.client_id,
        content_id: staleServerNote.content_id,
        status: 'applied',
        item: { ...staleServerNote, text: pushedRevB.text ?? '', updated_at: pushedRevB.updated_at },
      },
    ],
  });

  await expect
    .poll(async () => (await readAll(serviceWorker, 'notes'))[0]?.syncStatus)
    .toBe('synced');
});

for (const panelWidth of [320, 360] as const) {
  test(`5. panel layout has no horizontal overflow or clipped controls/errors at ${panelWidth}px`, async ({
    page,
    network,
  }) => {
    network.panelWidth = panelWidth;
    network.chatHandler = () => ({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: 'data: "Partial answer at narrow width"\n\ndata: Error: Something went wrong while streaming your answer\n\n',
    });

    await openSyntheticWatchPage(page);
    await signInViaPanel(page);
    await expect(page.locator('#clipinsights__loginBtn > span').first()).toHaveText('Settings');

    await addNote(page, 'Layout check note verifying clean wrapping without overflow');
    await expect(notes(page)).toHaveCount(1);

    const mainMetrics = await page.evaluate(() => {
      const host = document.querySelector('#clip-insights-host');
      const shadow = host?.shadowRoot;
      if (!shadow) throw new Error('Shadow root missing');
      const body = shadow.querySelector<HTMLElement>('#clipinsights__body');
      const main = shadow.querySelector<HTMLElement>('#clipinsights__mainContent');
      if (!body || !main) throw new Error('Panel elements missing');
      const bodyRect = body.getBoundingClientRect();

      const controlIds = [
        'clipinsights__loginBtn',
        'clipinsights__screenshotBtn',
        'clipinsights__summaryBtn',
        'clipinsights__keypointsBtn',
        'clipinsights__chatBtn',
        'clipinsights__noteInput',
        'clipinsights__addNoteBtn',
        'clipinsights__saveBtn',
        'clipinsights__uploadBtn',
        'clipinsights__copyTranscriptBtn',
        'clipinsights__clearBtn',
      ];

      const controls = controlIds.map((id) => {
        const el = shadow.querySelector<HTMLElement>(`#${id}`);
        if (!el) throw new Error(`Missing control #${id}`);
        const rect = el.getBoundingClientRect();
        const label = el.querySelector<HTMLElement>(':scope > span:not(.clipinsights__btnTooltip)');
        return {
          id,
          width: rect.width,
          height: rect.height,
          withinHorizontally: rect.left >= bodyRect.left - 0.5 && rect.right <= bodyRect.right + 0.5,
          withinVertically: rect.top >= bodyRect.top - 0.5 && rect.bottom <= bodyRect.bottom + 0.5,
          labelClipped: label ? label.scrollWidth > label.clientWidth + 1 : false,
          labelClippedVertically: label
            ? getComputedStyle(label).overflowY !== 'visible' && label.scrollHeight > label.clientHeight
            : false,
          labelText: label?.textContent ?? null,
        };
      });

      return {
        panelWidth: Math.round(bodyRect.width),
        panelHeight: Math.round(bodyRect.height),
        panelHeightVar: getComputedStyle(body).getPropertyValue('--ci-panel-height').trim(),
        bodyOverflowX: body.scrollWidth - body.clientWidth,
        mainOverflowX: main.scrollWidth - main.clientWidth,
        controls,
      };
    });

    expect(mainMetrics.panelWidth).toBe(panelWidth);
    expectPanelHeight(mainMetrics);
    expect(mainMetrics.bodyOverflowX, `body horizontal overflow at ${panelWidth}px`).toBeLessThanOrEqual(0);
    expect(mainMetrics.mainOverflowX, `main content horizontal overflow at ${panelWidth}px`).toBeLessThanOrEqual(0);
    for (const control of mainMetrics.controls) {
      expect(control.width, `#${control.id} width > 0`).toBeGreaterThan(0);
      expect(control.height, `#${control.id} height > 0`).toBeGreaterThan(0);
      expect(control.withinHorizontally, `#${control.id} fits horizontally inside ${panelWidth}px panel`).toBe(true);
      expect(control.withinVertically, `#${control.id} fits vertically inside ${panelWidth}px panel`).toBe(true);
      expect(
        control.labelClipped,
        `#${control.id} label "${control.labelText}" must not clip horizontally at ${panelWidth}px`,
      ).toBe(false);
      expect(
        control.labelClippedVertically,
        `#${control.id} label "${control.labelText}" must not clip vertically at ${panelWidth}px`,
      ).toBe(false);
    }

    await page.locator('#clipinsights__chatBtn').click();
    await expect(page.locator('#clipinsights__contextTime')).toHaveText('Full video context');
    await page.locator('#clipinsights__chatInput').fill('Check narrow error banner layout');
    await page.locator('#clipinsights__sendChatBtn').click();

    await expect(page.locator('.clipinsights__messageError[role="alert"]')).toBeVisible();
    await expect(toasts(page).filter({ hasText: 'Something went wrong' })).toBeVisible();

    const chatMetrics = await page.evaluate(() => {
      const shadow = document.querySelector('#clip-insights-host')?.shadowRoot;
      if (!shadow) throw new Error('Shadow root missing');
      const body = shadow.querySelector<HTMLElement>('#clipinsights__body')!;
      const chat = shadow.querySelector<HTMLElement>('#clipinsights__chatContainer')!;
      const statusBar = shadow.querySelector<HTMLElement>('#clipinsights__chatStatusBar')!;
      const messages = shadow.querySelector<HTMLElement>('#clipinsights__chatMessages')!;
      const inputRow = shadow.querySelector<HTMLElement>('#clipinsights__chatInputContainer')!;
      const errorAlert = shadow.querySelector<HTMLElement>('.clipinsights__messageError[role="alert"]')!;
      const toast = shadow.querySelector<HTMLElement>('.clipinsights__toast--error')!;
      const sendBtn = shadow.querySelector<HTMLElement>('#clipinsights__sendChatBtn')!;
      const closeBtn = shadow.querySelector<HTMLElement>('.clipinsights__viewActions .clipinsights__iconBtn')!;

      const bodyRect = body.getBoundingClientRect();
      const fitsInBody = (el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        return {
          width: r.width,
          height: r.height,
          overflowX: el.scrollWidth - el.clientWidth,
          withinHorizontally: r.left >= bodyRect.left - 0.5 && r.right <= bodyRect.right + 0.5,
          withinVertically: r.top >= bodyRect.top - 0.5 && r.bottom <= bodyRect.bottom + 0.5,
        };
      };

      return {
        panelHeight: Math.round(bodyRect.height),
        panelHeightVar: getComputedStyle(body).getPropertyValue('--ci-panel-height').trim(),
        bodyOverflowX: body.scrollWidth - body.clientWidth,
        chatOverflowX: chat.scrollWidth - chat.clientWidth,
        statusBarOverflowX: statusBar.scrollWidth - statusBar.clientWidth,
        messagesOverflowX: messages.scrollWidth - messages.clientWidth,
        inputRowOverflowX: inputRow.scrollWidth - inputRow.clientWidth,
        errorAlert: fitsInBody(errorAlert),
        toast: fitsInBody(toast),
        sendBtn: fitsInBody(sendBtn),
        closeBtn: fitsInBody(closeBtn),
      };
    });

    expectPanelHeight(chatMetrics);
    expect(chatMetrics.bodyOverflowX).toBeLessThanOrEqual(0);
    expect(chatMetrics.chatOverflowX).toBeLessThanOrEqual(0);
    expect(chatMetrics.statusBarOverflowX).toBeLessThanOrEqual(0);
    expect(chatMetrics.messagesOverflowX).toBeLessThanOrEqual(0);
    expect(chatMetrics.inputRowOverflowX).toBeLessThanOrEqual(0);
    expect(chatMetrics.errorAlert.overflowX).toBeLessThanOrEqual(0);
    expect(chatMetrics.errorAlert.withinHorizontally).toBe(true);
    expect(chatMetrics.toast.overflowX).toBeLessThanOrEqual(0);
    expect(chatMetrics.toast.withinHorizontally).toBe(true);
    expect(chatMetrics.toast.withinVertically).toBe(true);
    expect(chatMetrics.sendBtn.withinHorizontally).toBe(true);
    expect(chatMetrics.closeBtn.withinHorizontally).toBe(true);

    await page.locator('.clipinsights__viewActions .clipinsights__iconBtn').click();
    await expect(page.locator('#clipinsights__mainContent')).toBeVisible();

    await page.locator('#clipinsights__loginBtn').click();
    await expect(page.locator('#clipinsights__settingsContainer')).toBeVisible();
    await expect(page.locator('.clipinsights__profileEmail')).toHaveText('pro@e2e.invalid');

    const settingsMetrics = await page.evaluate(() => {
      const shadow = document.querySelector('#clip-insights-host')?.shadowRoot;
      if (!shadow) throw new Error('Shadow root missing');
      const body = shadow.querySelector<HTMLElement>('#clipinsights__body')!;
      const settings = shadow.querySelector<HTMLElement>('#clipinsights__settingsContainer')!;
      const settingsBody = shadow.querySelector<HTMLElement>('#clipinsights__settingsBody')!;
      const logoutBtn = shadow.querySelector<HTMLElement>('.clipinsights__logoutBtn')!;
      const bodyRect = body.getBoundingClientRect();
      const logoutRect = logoutBtn.getBoundingClientRect();
      return {
        panelHeight: Math.round(bodyRect.height),
        panelHeightVar: getComputedStyle(body).getPropertyValue('--ci-panel-height').trim(),
        bodyOverflowX: body.scrollWidth - body.clientWidth,
        settingsOverflowX: settings.scrollWidth - settings.clientWidth,
        settingsBodyOverflowX: settingsBody.scrollWidth - settingsBody.clientWidth,
        logoutWithinHorizontally: logoutRect.left >= bodyRect.left - 0.5 && logoutRect.right <= bodyRect.right + 0.5,
      };
    });

    expectPanelHeight(settingsMetrics);
    expect(settingsMetrics.bodyOverflowX).toBeLessThanOrEqual(0);
    expect(settingsMetrics.settingsOverflowX).toBeLessThanOrEqual(0);
    expect(settingsMetrics.settingsBodyOverflowX).toBeLessThanOrEqual(0);
    expect(settingsMetrics.logoutWithinHorizontally).toBe(true);

    await page.locator('.clipinsights__logoutBtn').click();
    const loggedOutToast = toasts(page).filter({ hasText: 'Successfully logged out.' });
    if (await loggedOutToast.isVisible().catch(() => false)) await loggedOutToast.click();
    await page.locator('#clipinsights__loginBtn').click();
    await expect(page.locator('#clipinsights__loginContainer')).toBeVisible();

    const loginMetrics = await page.evaluate(() => {
      const shadow = document.querySelector('#clip-insights-host')?.shadowRoot;
      if (!shadow) throw new Error('Shadow root missing');
      const body = shadow.querySelector<HTMLElement>('#clipinsights__body')!;
      const login = shadow.querySelector<HTMLElement>('#clipinsights__loginContainer')!;
      const submitBtn = shadow.querySelector<HTMLElement>('#clipinsights__submitLogin')!;
      const bodyRect = body.getBoundingClientRect();
      const submitRect = submitBtn.getBoundingClientRect();
      return {
        panelHeight: Math.round(bodyRect.height),
        panelHeightVar: getComputedStyle(body).getPropertyValue('--ci-panel-height').trim(),
        bodyOverflowX: body.scrollWidth - body.clientWidth,
        loginOverflowX: login.scrollWidth - login.clientWidth,
        submitWithinHorizontally: submitRect.left >= bodyRect.left - 0.5 && submitRect.right <= bodyRect.right + 0.5,
      };
    });

    expectPanelHeight(loginMetrics);
    expect(loginMetrics.bodyOverflowX).toBeLessThanOrEqual(0);
    expect(loginMetrics.loginOverflowX).toBeLessThanOrEqual(0);
    expect(loginMetrics.submitWithinHorizontally).toBe(true);
  });
}

test('6. a ClipInsightsDB from the first release upgrades in Chrome and keeps the notes', async ({ page, serviceWorker }) => {
  const note = {
    ...syncFields(SYNTHETIC_VIDEO_URL, Date.now()),
    clientId: '4b1f6a52-0c3e-4f7a-9d11-5a7e6c0b2d43',
    text: 'Written before the upgrade',
    videoTimestamp: 1,
  };
  await serviceWorker.evaluate(
    async ({ schema, row }) => {
      const settled = (request: IDBOpenDBRequest) =>
        new Promise<IDBDatabase>((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      await settled(indexedDB.deleteDatabase('ClipInsightsDB'));
      const open = indexedDB.open('ClipInsightsDB', 1);
      open.onupgradeneeded = () => {
        for (const [name, { keyPath, autoIncrement, indexes }] of Object.entries(schema)) {
          const store = open.result.createObjectStore(name, { keyPath, autoIncrement });
          for (const [index, spec] of Object.entries(indexes)) store.createIndex(index, spec.keyPath, { unique: spec.unique });
        }
        open.transaction!.objectStore('notes').add(row);
      };
      (await settled(open)).close();
    },
    { schema: CLIP_DB_SCHEMAS[1], row: note },
  );

  await openSyntheticWatchPage(page);
  await expect(notes(page)).toHaveText([note.text]);

  const upgraded = await serviceWorker.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('ClipInsightsDB');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction([...db.objectStoreNames]);
    const schema = Object.fromEntries(
      [...db.objectStoreNames].map((name) => {
        const store = tx.objectStore(name);
        const indexes = Object.fromEntries(
          [...store.indexNames].map((index) => [index, { keyPath: store.index(index).keyPath, unique: store.index(index).unique }]),
        );
        return [name, { keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes }];
      }),
    );
    const { version } = db;
    db.close();
    return { version, schema };
  });
  expect(upgraded.schema).toEqual(CLIP_DB_SCHEMAS[upgraded.version]);
  expect(upgraded.version).toBe(Math.max(...Object.keys(CLIP_DB_SCHEMAS).map(Number)));
});

test.describe('strict CORS token refresh in real Chrome', () => {
  test.describe('supported unpacked dev build (deterministic public key)', () => {
    test.use({
      manifestKey: UNPACKED_DEV_MANIFEST_KEY,
      autoAllowExtensionOrigin: false,
    });

    test('7. unpacked dev build refreshes expired access token via SW under strict exact-origin CORS', async ({
      page,
      extensionId,
      network,
    }) => {
      expect(extensionId).toBe(UNPACKED_DEV_EXTENSION_ID);
      expect(extensionId).not.toBe(PUBLISHED_STORE_EXTENSION_ID);

      // Exact non-production allowlist: only youtube.com and the deterministic dev extension ID.
      const devOrigin = `chrome-extension://${UNPACKED_DEV_EXTENSION_ID}`;
      network.setAllowedOrigins(['https://www.youtube.com', devOrigin]);
      network.requireFreshAccessToken = true;

      const initialRefresh = makeSyntheticJwt(SYNTHETIC_USER_ID, 86_400);
      const rotatedRefresh = makeSyntheticJwt(SYNTHETIC_USER_ID, 172_800);
      const freshAccess = makeSyntheticJwt(SYNTHETIC_USER_ID, 3600);
      // Issue an already-expired access token on login (simulating 5 minutes elapsed).
      network.loginHandler = () => ({
        access: makeSyntheticJwt(SYNTHETIC_USER_ID, -60),
        refresh: initialRefresh,
      });
      network.refreshHandler = (body) => {
        if (body.refresh !== initialRefresh) {
          return { status: 401, body: { detail: 'Token is invalid or expired', code: 'token_not_valid' } };
        }
        return { status: 200, body: { access: freshAccess, refresh: rotatedRefresh } };
      };

      await openSyntheticWatchPage(page);
      await signInViaPanel(page);

      // Open Settings (triggers authenticated /api/account/profile/ call).
      await page.locator('#clipinsights__loginBtn').click();
      await expect(page.locator('#clipinsights__settingsContainer')).toBeVisible();
      await expect(page.locator('.clipinsights__profileEmail')).toHaveText(SYNTHETIC_EMAIL);

      // Verify the service worker performed the refresh with the exact deterministic dev origin.
      const refreshCalls = network.apiCalls.filter((call) => call.path === '/api/account/refresh-token/');
      expect(refreshCalls.length).toBeGreaterThanOrEqual(1);
      expect(refreshCalls.every((call) => call.origin === devOrigin)).toBe(true);
      expect(network.rejectedCorsOrigins).toEqual([]);
    });
  });

  test.describe('unallowlisted unpacked build against strict production CORS', () => {
    test.use({
      manifestKey: undefined,
      autoAllowExtensionOrigin: false,
    });

    test('8. strict production CORS rejects an unknown unpacked extension origin during real Chrome SW refresh', async ({
      page,
      extensionId,
      network,
      extensionErrors,
    }) => {
      // Unpacked store build without `key` gets a path-derived ID that does NOT match the published store ID.
      expect(extensionId).not.toBe(PUBLISHED_STORE_EXTENSION_ID);
      expect(extensionId).not.toBe(UNPACKED_DEV_EXTENSION_ID);

      // Exact production allowlist from backend/core/settings.py (no dev ID, no wildcard).
      network.setAllowedOrigins(DEFAULT_PRODUCTION_CORS_ORIGINS);
      network.requireFreshAccessToken = true;

      // Login from https://www.youtube.com succeeds, issuing an expired access token so the next
      // auth check delegates refresh to the service worker (Origin: chrome-extension://<random-id>).
      network.loginHandler = () => ({
        access: makeSyntheticJwt(SYNTHETIC_USER_ID, -60),
        refresh: makeSyntheticJwt(SYNTHETIC_USER_ID, 86_400),
      });

      await openSyntheticWatchPage(page);
      await page.locator('#clipinsights__loginBtn').click();
      await page.locator('#clipinsights__emailInput').fill(SYNTHETIC_EMAIL);
      await page.locator('input.clipinsights__loginInputs[placeholder="Password"]').fill(SYNTHETIC_PASSWORD);
      await page.locator('#clipinsights__submitLogin').click();

      // Strict CORS does not allow the unknown unpacked extension origin, so Chrome blocks the
      // SW refresh response and the panel cannot remain signed in.
      const unknownOrigin = `chrome-extension://${extensionId}`;
      await expect.poll(() => network.rejectedCorsOrigins).toContain(unknownOrigin);
      // The button also reads "Sign in" while the refresh is in flight. The login view closes only
      // after the refresh settles, so wait for that before checking the signed-out state.
      await expect(page.locator('#clipinsights__loginContainer')).toHaveCount(0);
      await expect(page.locator('#clipinsights__loginBtn > span').first()).toHaveText('Sign in');
      // Without a refreshed token the service worker never reaches an authenticated endpoint.
      const workerPaths = network.apiCalls.filter((call) => call.origin === unknownOrigin).map((call) => call.path);
      expect(new Set(workerPaths)).toEqual(new Set(['/api/account/refresh-token/']));

      // Also verify unknown origins are rejected directly on /api/account/refresh-token/.
      const corsProbe = await page.evaluate(async (apiOrigin) => {
        try {
          const res = await fetch(`${apiOrigin}/api/account/refresh-token/`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh: 'probe' }),
          });
          return { ok: res.ok, status: res.status };
        } catch {
          return { ok: false, status: 0 };
        }
      }, SYNTHETIC_API_ORIGIN);
      // https://www.youtube.com is in DEFAULT_PRODUCTION_CORS_ORIGINS, while the SW's unknown
      // chrome-extension://<id> origin was rejected above.
      expect(corsProbe.status).toBe(200);

      // Drain only expected CORS/network errors from the intentionally rejected SW origin.
      const unexpectedErrors = extensionErrors.filter(
        (msg) => !/CORS|Access-Control-Allow-Origin|Failed to load resource|ERR_FAILED/i.test(msg),
      );
      expect(unexpectedErrors).toEqual([]);
      extensionErrors.length = 0;
    });
  });
});
