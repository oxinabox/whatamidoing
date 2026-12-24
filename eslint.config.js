import js from '@eslint/js';

// The page's scripts run in a browser: name the browser globals they use.
const browser = Object.fromEntries([
  'cancelAnimationFrame', 'clearTimeout', 'console', 'document', 'fetch', 'localStorage', 'location',
  'matchMedia', 'requestAnimationFrame', 'setInterval', 'setTimeout', 'URLSearchParams', 'window',
].map((name) => [name, 'readonly']));

export default [
  js.configs.recommended,
  // cards.js also names document in a comment, which the built-in check would call a redeclaration.
  { files: ['web/**/*.js'], languageOptions: { globals: browser }, rules: { 'no-redeclare': ['error', { builtinGlobals: false }] } },
];
