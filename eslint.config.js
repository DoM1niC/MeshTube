import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import ts from 'typescript-eslint';

export default ts.config(
  {
    ignores: [
      '**/node_modules/',
      '**/build/',
      '**/dist/',
      '**/.svelte-kit/',
      '**/data/',
      'apps/server/drizzle/',
      // Capacitor: generiertes Android-Projekt + SPA-Build für die App
      'apps/mobile/android/',
      // Vendorter MoQ-Reader aus MediaMTX — bleibt bewusst nah am Original
      // (bei Updates dagegen diffen), unsere Stilregeln gelten dort nicht.
      'apps/web/src/lib/moq/',
      'apps/web/build-app/',
    ],
  },
  js.configs.recommended,
  ...ts.configs.recommended,
  ...svelte.configs['flat/recommended'],
  prettier,
  ...svelte.configs['flat/prettier'],
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      // Wir nutzen keinen Base-Path — normale interne hrefs sind gewollt.
      'svelte/no-navigation-without-resolve': 'off',
    },
  },
  {
    files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
    languageOptions: {
      parserOptions: { parser: ts.parser },
    },
  },
);
