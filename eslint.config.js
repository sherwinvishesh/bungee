import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['references/**', 'sandbox/**', 'build/**', '**/dist/**', '**/out/**', '**/release/**', 'node_modules/**', '**/*.d.ts'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': 'off',
    },
  },
  {
    files: ['apps/*/src/renderer/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // The website's scripts are plain browser scripts; its checks run page code inside a browser.
    files: ['websites/js/**/*.js', 'tools/site/**/*.mjs'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // core must run in plain Node: no Electron anywhere in it.
    files: ['packages/core/**/*.ts', 'packages/driver/**/*.ts', 'packages/providers/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: [{ name: 'electron', message: 'Engine packages must not import Electron.' }] }],
    },
  },
  {
    // CommonJS hooks that tools load with require (electron-builder's afterPack).
    files: ['scripts/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
);
