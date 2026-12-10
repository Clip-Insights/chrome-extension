import { GOOGLE_LOGIN_MSG, type GoogleLoginRequest } from '@/core/auth/googleLogin';
import { isNonceRequest } from '@/core/storage/protocol';
import { isAuthChanged, isOpenContent, isSyncKick } from '@/core/sync/messages';
import { handleGoogleLoginMessage } from './googleAuth';
import { getStorageNonce } from './storageNonce';
import { openContent } from './sync/content';
import { requestSync } from './sync/engine';

/** Background sync wakes at least this often (backend docs/NOTES_SYNC.md, B2). */
const SYNC_ALARM = 'clipinsights-sync';
const SYNC_PERIOD_MINUTES = 5;
/** Local writes come in bursts (typing, several screenshots): wait a moment, then send them together. */
const KICK_DELAY_MS = 2_000;

function startSync(force = false): void {
  requestSync(force).catch((error: unknown) => console.error('Clip Insights: sync failed', error));
}

function ensureAlarm(): void {
  void chrome.alarms.get(SYNC_ALARM).then((alarm) => {
    if (!alarm) void chrome.alarms.create(SYNC_ALARM, { periodInMinutes: SYNC_PERIOD_MINUTES, delayInMinutes: 1 });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  startSync();
});
chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  startSync();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM) startSync();
});

let kickTimer: ReturnType<typeof setTimeout> | undefined;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only this extension's own content scripts and pages talk to the worker.
  if (sender.id !== chrome.runtime.id) return;

  if (isNonceRequest(message)) {
    getStorageNonce().then(
      (nonce) => sendResponse({ nonce }),
      (error: unknown) => {
        console.error('Clip Insights: could not create the storage nonce', error);
        sendResponse({ error: error instanceof Error ? error.message : String(error) });
      },
    );
    return true; // keep channel open for async response
  }

  if (isSyncKick(message)) {
    clearTimeout(kickTimer);
    kickTimer = setTimeout(() => startSync(), KICK_DELAY_MS);
    return;
  }

  if (isAuthChanged(message)) {
    startSync(true);
    return;
  }

  if (isOpenContent(message)) {
    openContent({ platform: message.platform, contentId: message.contentId }).then(sendResponse, (error: unknown) => {
      console.error('Clip Insights: could not open content for sync', error);
      sendResponse({ changed: false });
    });
    startSync();
    return true;
  }

  if (!message || typeof message !== 'object' || (message as { type?: string }).type !== GOOGLE_LOGIN_MSG) {
    return;
  }

  void handleGoogleLoginMessage(message as GoogleLoginRequest).then(sendResponse);
  return true; // keep channel open for async response
});
