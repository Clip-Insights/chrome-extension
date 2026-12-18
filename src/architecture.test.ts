import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import {
  checkDirectoryBoundaries,
  checkSourceBoundaries,
  resolveImportTarget,
} from '../scripts/check-boundaries.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

describe('extension architecture boundaries (resolved-path AST checker)', () => {
  it('passes with zero violations across the real src/ tree', () => {
    const report = checkDirectoryBoundaries(REPO_ROOT);
    expect(report.filesChecked).toBeGreaterThan(50);
    expect(report.violations).toEqual([]);
  });

  it('resolves both @/ aliases and relative imports to normalized src/ paths', () => {
    expect(resolveImportTarget('src/features/chat/ChatView.tsx', '@/features/notes/useNotes')).toBe(
      'src/features/notes/useNotes',
    );
    expect(resolveImportTarget('src/features/chat/ChatView.tsx', '../notes/useNotes')).toBe(
      'src/features/notes/useNotes',
    );
    expect(resolveImportTarget('src/core/auth/session.ts', '../../ui/Panel')).toBe('src/ui/Panel');
    expect(resolveImportTarget('src/features/chat/ChatView.tsx', 'react')).toBeNull();
  });

  describe('feature-slice-isolation', () => {
    it('rejects an alias cross-feature import', () => {
      const violations = checkSourceBoundaries(
        'src/features/chat/ChatView.tsx',
        `import { useNotes } from '@/features/notes/useNotes';\nexport const x = useNotes;\n`,
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toMatchObject({
        rule: 'feature-slice-isolation',
        specifier: '@/features/notes/useNotes',
        resolvedTarget: 'src/features/notes/useNotes',
      });
    });

    it('rejects a relative cross-feature import (direct and nested)', () => {
      const direct = checkSourceBoundaries(
        'src/features/chat/ChatView.tsx',
        `import { useNotes } from '../notes/useNotes';\nexport const x = useNotes;\n`,
      );
      expect(direct).toHaveLength(1);
      expect(direct[0]).toMatchObject({
        rule: 'feature-slice-isolation',
        specifier: '../notes/useNotes',
        resolvedTarget: 'src/features/notes/useNotes',
      });

      const nested = checkSourceBoundaries(
        'src/features/chat/sub/Helper.ts',
        `export { useNotes } from '../../notes/useNotes';\n`,
      );
      expect(nested).toHaveLength(1);
      expect(nested[0]).toMatchObject({
        rule: 'feature-slice-isolation',
        specifier: '../../notes/useNotes',
        resolvedTarget: 'src/features/notes/useNotes',
      });
    });

    it('accepts legal intra-feature imports and public @/core/... APIs', () => {
      const violations = checkSourceBoundaries(
        'src/features/chat/ChatView.tsx',
        [
          `import { limitTone } from '@/core/limits/limitService';`,
          `import { renderMarkdown } from '@/core/markdown';`,
          `import { usePlatform } from '@/ui/PlatformContext';`,
          `import type { UseChat } from './useChat';`,
          `import { buildHistory } from '@/features/chat/useChat';`,
          `export { limitTone, renderMarkdown, usePlatform, buildHistory };`,
          `export type { UseChat };`,
        ].join('\n'),
      );
      expect(violations).toEqual([]);
    });
  });

  describe('core-layer-isolation', () => {
    it.each([
      ['@/ui/Panel', 'src/ui/Panel'],
      ['../../ui/Panel', 'src/ui/Panel'],
      ['@/features/chat/useChat', 'src/features/chat/useChat'],
      ['../../features/chat/useChat', 'src/features/chat/useChat'],
      ['@/platforms/youtube/YouTubeAdapter', 'src/platforms/youtube/YouTubeAdapter'],
      ['../../platforms/youtube/YouTubeAdapter', 'src/platforms/youtube/YouTubeAdapter'],
    ])('rejects src/core importing %s (resolves to %s)', (specifier, resolvedTarget) => {
      const violations = checkSourceBoundaries(
        'src/core/storage/repository.ts',
        `import { forbidden } from '${specifier}';\nexport const x = forbidden;\n`,
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toMatchObject({
        rule: 'core-layer-isolation',
        specifier,
        resolvedTarget,
      });
    });

    it('accepts src/core importing other public @/core/... APIs', () => {
      const violations = checkSourceBoundaries(
        'src/core/storage/repository.ts',
        [
          `import type { PlatformAdapter } from '@/core/platform/types';`,
          `import { kickSync } from '@/core/sync/messages';`,
          `import { openClipDb } from './clipDb';`,
          `export { kickSync, openClipDb };`,
          `export type { PlatformAdapter };`,
        ].join('\n'),
      );
      expect(violations).toEqual([]);
    });
  });

  describe('platform-adapter-boundary', () => {
    it.each([
      '@/platforms/youtube/YouTubeAdapter',
      '../../platforms/youtube/YouTubeAdapter',
      '@/platforms',
      '../../platforms/index',
    ])('rejects features importing concrete platform module %s', (specifier) => {
      const violations = checkSourceBoundaries(
        'src/features/chat/useChat.ts',
        `import { YouTubeAdapter } from '${specifier}';\nexport const x = YouTubeAdapter;\n`,
      );
      expect(violations).toHaveLength(1);
      expect(violations[0].rule).toBe('platform-adapter-boundary');
    });

    it('allows features to depend on platform types and PlatformContext', () => {
      const violations = checkSourceBoundaries(
        'src/features/chat/useChat.ts',
        [
          `import type { PlatformAdapter } from '@/core/platform/types';`,
          `import type { PlatformAdapter as TypesAdapter } from '@/platforms/types';`,
          `import { usePlatform } from '@/ui/PlatformContext';`,
          `export { usePlatform };`,
          `export type { PlatformAdapter, TypesAdapter };`,
        ].join('\n'),
      );
      expect(violations).toEqual([]);
    });
  });

  describe('auth-token-storage-boundary', () => {
    it('rejects direct localStorage access in src/core/auth/** outside the approved migration file', () => {
      const bare = checkSourceBoundaries(
        'src/core/auth/session.ts',
        `export function leak() { return localStorage.getItem('access'); }\n`,
      );
      expect(bare).toHaveLength(1);
      expect(bare[0].rule).toBe('auth-token-storage-boundary');

      const viaWindow = checkSourceBoundaries(
        'src/core/auth/tokens.ts',
        `export function leak() { return window.localStorage.getItem('access'); }\n`,
      );
      expect(viaWindow).toHaveLength(1);
      expect(viaWindow[0].rule).toBe('auth-token-storage-boundary');
    });

    it('allows legacy read/remove migration in tokenStore.ts but rejects localStorage.setItem', () => {
      const migrationRead = checkSourceBoundaries(
        'src/core/auth/tokenStore.ts',
        `export function migrate() { const v = localStorage.getItem('access'); localStorage.removeItem('access'); return v; }\n`,
      );
      expect(migrationRead).toEqual([]);

      const migrationWrite = checkSourceBoundaries(
        'src/core/auth/tokenStore.ts',
        `export function bad() { localStorage.setItem('access', 'secret'); }\n`,
      );
      expect(migrationWrite).toHaveLength(1);
      expect(migrationWrite[0].rule).toBe('auth-token-storage-boundary');

      const sessionInTokenStore = checkSourceBoundaries(
        'src/core/auth/tokenStore.ts',
        `export function bad() { sessionStorage.setItem('access', 'secret'); }\n`,
      );
      expect(sessionInTokenStore).toHaveLength(1);
      expect(sessionInTokenStore[0].rule).toBe('auth-token-storage-boundary');
    });

    it('rejects localStorage and sessionStorage across features and background modules', () => {
      for (const [file, code] of [
        ['src/features/auth/useAuth.ts', `export function bad() { localStorage.setItem('access', 'tok'); }\n`],
        ['src/background/googleAuth.ts', `export function bad() { localStorage.setItem('access', 'tok'); }\n`],
        ['src/core/auth/session.ts', `export function bad() { sessionStorage.setItem('access', 'tok'); }\n`],
      ] as const) {
        const violations = checkSourceBoundaries(file, code);
        expect(violations, file).toHaveLength(1);
        expect(violations[0].rule).toBe('auth-token-storage-boundary');
      }
    });

    it('rejects ImportTypeNode, import.meta.glob, and non-literal dynamic imports across boundaries', () => {
      const importType = checkSourceBoundaries(
        'src/features/chat/ChatView.tsx',
        `export type Leak = import('@/features/timeline/useTimeline').Foo;\n`,
      );
      expect(importType).toHaveLength(1);
      expect(importType[0].rule).toBe('feature-slice-isolation');

      const globImport = checkSourceBoundaries(
        'src/features/chat/ChatView.tsx',
        `export const mods = import.meta.glob('../timeline/*.ts');\n`,
      );
      expect(globImport).toHaveLength(1);
      expect(globImport[0].rule).toBe('feature-slice-isolation');

      const nonLiteral = checkSourceBoundaries(
        'src/features/chat/ChatView.tsx',
        `export const load = (name: string) => import(\`../\${name}/index.ts\`);\n`,
      );
      expect(nonLiteral).toHaveLength(1);
      expect(nonLiteral[0].rule).toBe('feature-slice-isolation');
    });
  });
});

describe('ESLint typed and boundary rules (programmatic API)', () => {
  const eslint = new ESLint({ cwd: REPO_ROOT });

  async function lintSnippet(relFilePath: string, code: string) {
    const [result] = await eslint.lintText(code, { filePath: path.join(REPO_ROOT, relFilePath) });
    return result.messages;
  }

  it('rejects an unhandled floating storage promise', async () => {
    const messages = await lintSnippet(
      'src/core/storage/repository.ts',
      [
        'async function saveRecord(): Promise<void> {}',
        'export function persistWithoutAwait(): void {',
        '  saveRecord();',
        '}',
      ].join('\n'),
    );
    expect(messages.some((m) => m.ruleId === '@typescript-eslint/no-floating-promises')).toBe(true);
  });

  it('accepts an awaited or explicitly caught promise', async () => {
    const messages = await lintSnippet(
      'src/core/storage/repository.ts',
      [
        'async function saveRecord(): Promise<void> {}',
        'export async function persistProperly(): Promise<void> {',
        '  await saveRecord();',
        '}',
      ].join('\n'),
    );
    expect(messages).toEqual([]);
  });

  it('rejects both alias and relative cross-feature imports via ESLint', async () => {
    const aliasMessages = await lintSnippet(
      'src/features/chat/ChatView.tsx',
      `import { useNotes } from '@/features/notes/useNotes';\nexport const x = useNotes;\n`,
    );
    expect(aliasMessages.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);

    const relativeMessages = await lintSnippet(
      'src/features/chat/ChatView.tsx',
      `import { useNotes } from '../notes/useNotes';\nexport const x = useNotes;\n`,
    );
    expect(relativeMessages.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
  });

  it('rejects core importing ui, features, or platforms via ESLint', async () => {
    for (const specifier of [
      '@/ui/Panel',
      '../../ui/Panel',
      '@/features/chat/useChat',
      '@/platforms/youtube/YouTubeAdapter',
    ]) {
      const messages = await lintSnippet(
        'src/core/storage/repository.ts',
        `import { forbidden } from '${specifier}';\nexport const x = forbidden;\n`,
      );
      expect(messages.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
    }
  });

  it('rejects direct localStorage and sessionStorage access across src/** via ESLint', async () => {
    for (const [file, code] of [
      ['src/core/auth/session.ts', `export function readLeak(): string | null { return localStorage.getItem('access'); }\n`],
      ['src/core/auth/session.ts', `export function sessLeak(): void { sessionStorage.setItem('access', 'x'); }\n`],
      ['src/features/chat/ChatView.tsx', `export function featLeak(): void { localStorage.setItem('access', 'x'); }\n`],
      ['src/background/googleAuth.ts', `export function bgLeak(): void { localStorage.setItem('access', 'x'); }\n`],
    ] as const) {
      const messages = await lintSnippet(file, code);
      expect(messages.some((m) => m.ruleId === 'no-restricted-globals'), file).toBe(true);
    }
  });

  it('rejects missing React Hook effect dependencies via ESLint', async () => {
    const messages = await lintSnippet(
      'src/features/chat/ChatView.tsx',
      [
        `import { useEffect } from 'react';`,
        `export function Probe({ onLoad }: { onLoad: () => void }) {`,
        `  useEffect(() => {`,
        `    onLoad();`,
        `  }, []);`,
        `  return null;`,
        `}`,
      ].join('\n'),
    );
    expect(messages.some((m) => m.ruleId === 'react-hooks/exhaustive-deps')).toBe(true);
  });

  it('accepts legal public @/core/... imports in a feature via ESLint', async () => {
    const messages = await lintSnippet(
      'src/features/chat/ChatView.tsx',
      [
        `import { limitTone } from '@/core/limits/limitService';`,
        `export function LegalProbe() {`,
        `  return limitTone(5, 3);`,
        `}`,
      ].join('\n'),
    );
    expect(messages).toEqual([]);
  });
});
