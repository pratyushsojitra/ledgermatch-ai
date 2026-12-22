import tsParser from '@typescript-eslint/parser';

export default [
  {
    files: ['packages/application/src/**/*.ts', 'packages/infrastructure/src/**/*.ts', 'apps/api/src/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.object.name="Math"][callee.property.name="round"] BinaryExpression[operator="*"] CallExpression[callee.name="Number"]',
          message: 'Do not use Math.round(Number(...) * ...) for money/quantity. Use bigint minor-unit helpers.',
        },
        {
          selector:
            'CallExpression[callee.object.name="Math"][callee.property.name="round"] BinaryExpression[operator="*"] MemberExpression[object.callee.name="Number"]',
          message: 'Do not use Math.round(Number(...) * ...) for money/quantity. Use bigint minor-unit helpers.',
        },
      ],
    },
  },
];
