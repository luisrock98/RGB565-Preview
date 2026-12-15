const eslint = require('@eslint/js');
const tseslint = require('typescript-eslint');
const figma = require('@figma/eslint-plugin-figma-plugins');

module.exports = tseslint.config(
  { ignores: ['dist/', '.test-build/'] },
  eslint.configs.recommended,
  { files: ['**/*.ts'], extends: tseslint.configs.recommended },
  {
    files: ['src/**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: __dirname } },
    plugins: { '@figma/figma-plugins': figma },
    rules: figma.configs.recommended.rules,
  },
  {
    files: ['scripts/*.mjs', 'tests/*.cjs', 'eslint.config.js'],
    languageOptions: {
      globals: { Buffer: 'readonly', clearTimeout: 'readonly', queueMicrotask: 'readonly', structuredClone: 'readonly', console: 'readonly', process: 'readonly',
        require: 'readonly', module: 'readonly', setTimeout: 'readonly', setImmediate: 'readonly',
        __dirname: 'readonly', Uint8ClampedArray: 'readonly' },
    },
  },
);
