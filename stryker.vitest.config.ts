import base from './vite.config.ts';

export default {
  ...base,
  test: {
    ...base.test,
    // Without its own module registry, a test file reports the mutant coverage of every test file
    // that ran before it.
    isolate: true,
  },
};
