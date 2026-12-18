import fs from 'node:fs';
import path from 'node:path';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const FEATURES_DIR = path.join(import.meta.dirname, 'src', 'features');
const featureNames = fs
  .readdirSync(FEATURES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const platformPatternsForFeatures = [
  {
    regex: '^@/platforms(?!/types(?:\\.ts)?$)(?:/|$)',
    message:
      'Features must not import concrete platform adapters. Use @/core/platform/types, @/platforms/types, or @/ui/PlatformContext.',
  },
  {
    regex: '^\\.\\./(?:.*/)?platforms(?!/types(?:\\.ts)?$)(?:/|$)',
    message:
      'Features must not import concrete platform adapters. Use @/core/platform/types, @/platforms/types, or @/ui/PlatformContext.',
  },
];

const featureIsolationConfigs = featureNames.flatMap((feature) => {
  const sharedPatterns = [
    {
      regex: `^@/features/(?!${feature}(?:/|$))`,
      message: `Feature "${feature}" must not import from another feature. Share via src/core, props, or context.`,
    },
    {
      regex: `^\\.\\./(?:.*/)?features/(?!${feature}(?:/|$))`,
      message: `Feature "${feature}" must not import from another feature. Share via src/core, props, or context.`,
    },
    ...platformPatternsForFeatures,
  ];

  return [
    {
      name: `clipinsights/feature-isolation/${feature}/top-level`,
      files: [`src/features/${feature}/*.{ts,tsx}`],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              ...sharedPatterns,
              {
                regex: '^\\.\\./(?!\\.\\./)',
                message: `Feature "${feature}" must not import from a sibling feature via relative path. Share via src/core, props, or context.`,
              },
            ],
          },
        ],
      },
    },
    {
      name: `clipinsights/feature-isolation/${feature}/nested`,
      files: [`src/features/${feature}/*/**/*.{ts,tsx}`],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: sharedPatterns,
          },
        ],
      },
    },
  ];
});

export default [
  {
    name: 'clipinsights/ignores',
    ignores: ['dist/**', 'node_modules/**', 'playwright-report/**', 'test-results/**', 'coverage/**'],
  },
  {
    name: 'clipinsights/ts-react',
    files: ['src/**/*.{ts,tsx}'],
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        ecmaFeatures: { jsx: true },
      },
      globals: {
        ...globals.browser,
        ...globals.webextensions,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    name: 'clipinsights/core-boundary',
    files: ['src/core/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@/(ui|features|platforms)(?:/|$)',
              message:
                'src/core/** must stay independent of src/ui/**, src/features/**, and src/platforms/**.',
            },
            {
              regex: '^\\.\\./(?:.*/)?(ui|features|platforms)(?:/|$)',
              message:
                'src/core/** must stay independent of src/ui/**, src/features/**, and src/platforms/**.',
            },
          ],
        },
      ],
    },
  },
  ...featureIsolationConfigs,
  {
    name: 'clipinsights/web-storage-boundary',
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/core/auth/tokenStore.ts', 'src/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'localStorage',
          message:
            'Do not access page-readable localStorage anywhere in src/**. Use chrome.storage.local (and src/core/auth/tokenStore.ts for tokens).',
        },
        {
          name: 'sessionStorage',
          message:
            'Do not access page-readable sessionStorage anywhere in src/**. Use chrome.storage.local or chrome.storage.session.',
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'window',
          property: 'localStorage',
          message:
            'Do not access page-readable localStorage anywhere in src/**. Use chrome.storage.local.',
        },
        {
          object: 'globalThis',
          property: 'localStorage',
          message:
            'Do not access page-readable localStorage anywhere in src/**. Use chrome.storage.local.',
        },
        {
          object: 'self',
          property: 'localStorage',
          message:
            'Do not access page-readable localStorage anywhere in src/**. Use chrome.storage.local.',
        },
        {
          object: 'window',
          property: 'sessionStorage',
          message:
            'Do not access page-readable sessionStorage anywhere in src/**. Use chrome.storage.local or chrome.storage.session.',
        },
        {
          object: 'globalThis',
          property: 'sessionStorage',
          message:
            'Do not access page-readable sessionStorage anywhere in src/**. Use chrome.storage.local or chrome.storage.session.',
        },
        {
          object: 'self',
          property: 'sessionStorage',
          message:
            'Do not access page-readable sessionStorage anywhere in src/**. Use chrome.storage.local or chrome.storage.session.',
        },
      ],
    },
  },
  {
    name: 'clipinsights/auth-token-store-no-write-localstorage',
    files: ['src/core/auth/tokenStore.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'sessionStorage',
          message: 'Do not access page-readable sessionStorage in tokenStore.ts.',
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'localStorage',
          property: 'setItem',
          message:
            'tokenStore.ts may only migrate and remove legacy localStorage tokens; never write tokens to localStorage.',
        },
        {
          object: 'window',
          property: 'sessionStorage',
          message: 'Do not access page-readable sessionStorage in tokenStore.ts.',
        },
        {
          object: 'globalThis',
          property: 'sessionStorage',
          message: 'Do not access page-readable sessionStorage in tokenStore.ts.',
        },
        {
          object: 'self',
          property: 'sessionStorage',
          message: 'Do not access page-readable sessionStorage in tokenStore.ts.',
        },
      ],
    },
  },
];
