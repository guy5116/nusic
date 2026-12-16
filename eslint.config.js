import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Bans from docs/spec/security.md §9 and CLAUDE.md conventions.
const bannedSyntax = [
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'Render text with React; dangerouslySetInnerHTML is banned (security.md §1).',
  },
  {
    selector: 'MemberExpression[property.name=/^(innerHTML|outerHTML)$/]',
    message: 'innerHTML/outerHTML are banned (security.md §9).',
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(insertAdjacentHTML|write|writeln)$/][callee.object.name='document']",
    message: 'document.write is banned.',
  },
  {
    selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
    message: 'insertAdjacentHTML is banned (security.md §9).',
  },
  {
    selector: 'ExportDefaultDeclaration',
    message: 'No default exports (CLAUDE.md conventions).',
  },
  {
    selector:
      "CallExpression[callee.object.name='nativeImage'][callee.property.name=/^create(FromBuffer|FromDataURL|FromBitmap|FromPath|ThumbnailFromPath)$/]",
    message: 'Untrusted images are never decoded in main (ADR-015).',
  },
];

// require() and import() can reach child_process too; same exemptions as the import ban.
const childProcessSyntax = [
  {
    selector: "CallExpression[callee.name='require'][arguments.0.value=/^(node:)?child_process$/]",
    message: 'Only src/main/tools and src/main/downloads may spawn processes.',
  },
  {
    selector: 'ImportExpression[source.value=/^(node:)?child_process$/]',
    message: 'Only src/main/tools and src/main/downloads may spawn processes.',
  },
];

const bannedImports = {
  paths: [
    {
      name: 'child_process',
      message: 'Only src/main/tools and src/main/downloads may spawn processes.',
    },
    {
      name: 'node:child_process',
      message: 'Only src/main/tools and src/main/downloads may spawn processes.',
    },
    { name: '@electron/remote', message: '@electron/remote is banned (security.md §2).' },
  ],
};

export default tseslint.config(
  {
    ignores: [
      'out/**',
      'release/**',
      'dist/**',
      'coverage/**',
      '.artifacts/**',
      'spikes/**',
      // Agent worktrees are separate checkouts with their own lint runs.
      '.claude/**',
      'tests/fixtures/generated/**',
      'node_modules/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      'no-restricted-syntax': ['error', ...bannedSyntax, ...childProcessSyntax],
      'no-restricted-imports': ['error', bannedImports],
      'no-eval': 'error',
      'no-new-func': 'error',
      '@typescript-eslint/no-implied-eval': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    // The only places allowed to spawn child processes (security.md §3).
    files: [
      'src/main/tools/**/*.ts',
      'src/main/downloads/**/*.ts',
      'scripts/**/*.{ts,mjs}',
      'tests/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': ['error', { paths: bannedImports.paths.slice(2) }],
      'no-restricted-syntax': ['error', ...bannedSyntax],
    },
  },
  {
    // Tool configs require default exports.
    files: ['*.config.{ts,js,mjs,cjs}', 'electron.vite.config.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...bannedSyntax.filter((b) => b.selector !== 'ExportDefaultDeclaration'),
      ],
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    ...tseslint.configs.disableTypeChecked,
  },
);
