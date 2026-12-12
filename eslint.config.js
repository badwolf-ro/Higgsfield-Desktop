const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  {
    files: ['main.js', 'eslint.config.js', 'scripts/**/*.js', 'src/main/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
  },
  {
    // Sandboxed preloads: only require('electron').
    files: ['src/preload/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.browser, require: 'readonly' } },
  },
  {
    // Loaded by the main process (require) and by pages (<script src>).
    files: ['src/shared/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, module: 'writable', process: 'readonly' } },
  },
  {
    // Page scripts share one global scope, filled in by the <script> tags before them.
    files: ['src/renderer/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.browser, dockview: 'readonly', HFActions: 'readonly', HFBadge: 'readonly', HFKeys: 'readonly', HFClaude: 'readonly' },
    },
  },
  {
    rules: {
      'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-control-regex': 'off', // filename cleaning strips control characters on purpose
    },
  },
];
