import js from '@eslint/js';
import next from '@next/eslint-plugin-next';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const forbidImports = (files, group, message) => ({
  files,
  rules: { 'no-restricted-imports': ['error', { patterns: [{ group, message }] }] },
});

export default tseslint.config(
  // .claude holds the session recorder, which is kept separate from the application.
  {
    ignores: ['**/dist/**', '**/.next/**', '**/next-env.d.ts', '.ai-session-raw/**', '.claude/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: { '@next/next': next, 'react-hooks': reactHooks },
    settings: { next: { rootDir: 'apps/web' } },
    rules: {
      ...next.configs.recommended.rules,
      ...next.configs['core-web-vitals'].rules,
      ...reactHooks.configs.recommended.rules,
    },
  },

  // Dependency direction: entry points -> worker and modules -> platform -> contracts.
  forbidImports(
    ['apps/server/src/platform/**'],
    ['**/modules/**', '**/worker/**'],
    'platform must not depend on business modules.',
  ),
  forbidImports(
    ['apps/server/src/modules/**'],
    ['**/worker/**'],
    'Business modules must not depend on the worker process.',
  ),
  forbidImports(
    ['apps/web/**'],
    ['**/server/**', '@seat-booking/server*'],
    'The web app talks to the server through the API and @seat-booking/contracts only.',
  ),
);
