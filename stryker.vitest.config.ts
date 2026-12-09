import { configDefaults } from 'vitest/config';

import base from './vite.config.ts';

export default {
  ...base,
  test: {
    ...base.test,
    // Without its own module registry, a test file reports the mutant coverage of every test file
    // that ran before it.
    isolate: true,
    // The sandbox copy has no Git index, so the repository's word record cannot be measured there.
    exclude: [...configDefaults.exclude, 'tests/instructionWordsRecord.integration.test.ts'],
  },
};
