import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Shared flat config for Node packages. */
export default tseslint.config(
  { ignores: ['dist/**', 'src/generated/**', 'coverage/**', '.next/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
    },
  },
);
