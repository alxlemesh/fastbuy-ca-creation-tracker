// https://github.com/metarhia/eslint-config-metarhia
// Пример использования https://github.com/metarhia/metacom/blob/master/eslint.config.js
import config from 'eslint-config-metarhia';
import perfectionist from 'eslint-plugin-perfectionist';

export default [
  ...config,
  {
    languageOptions: {
      sourceType: 'module',
    },
  },
  {
    plugins: { perfectionist },
    rules: {
      'perfectionist/sort-imports': [
        'error',
        {
          groups: ['builtin', 'external', 'subpath', 'parent', 'sibling', 'index'],
          newlinesBetween: 0,
        },
      ],
      'perfectionist/sort-named-imports': 'error',
      'no-unused-vars': 'error',
      'max-len': [
        'error',
        {
          code: 100,
          ignoreComments: true,
          ignoreUrls: true,
          ignoreStrings: true,
          ignoreTemplateLiterals: true,
        },
      ],
      'prefer-template': 'error',
      'lines-between-class-members': ['error', 'always', { exceptAfterSingleLine: true }],
      'space-in-parens': ['error', 'never'],
      'no-multi-spaces': 'error',
      'padding-line-between-statements': [
        'error',
        { blankLine: 'always', prev: 'import', next: '*' },
        { blankLine: 'any', prev: 'import', next: 'import' },
      ],
      // Скобки расставляет Prettier: лишние он убирает сам, а правило ловило бы только те, что он
      // ставит намеренно, — вокруг await в выражениях, `??` в ветке тернарного оператора
      'no-extra-parens': 'off',
      'consistent-return': ['error', { treatUndefinedAsUnspecified: false }],
    },
  },
  { ignores: ['.vscode/'] },
];
