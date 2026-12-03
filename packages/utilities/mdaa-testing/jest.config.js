const baseConfig = require('../../../jest.config');

module.exports = {
  ...baseConfig,
  // Transpile only: type-checking each test file holds aws-cdk-lib's types in memory and exhausts the
  // CI heap cap. The package's `tsc` build already type-checks these tests.
  transform: {
    '^.+.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.jest.json' }],
  },
};
