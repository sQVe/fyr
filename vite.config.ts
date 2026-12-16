import { format, lint, react, vitest } from '@sqve/stomme-style';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  lint: {
    extends: [lint, react, vitest],
    ignorePatterns: ['mods/**/main.js', 'mods/**/gpui-kit.d.ts'],
  },
  fmt: {
    ...format,
    ignorePatterns: [
      'pnpm-lock.yaml',
      'package.json',
      'AGENTS.md',
      'docs/stomme/**',
      'external-skills/*/**',
      'rules/coding.md',
      'rules/typescript.md',
      'mods/**/main.js',
      'mods/**/gpui-kit.d.ts',
    ],
  },
  test: {
    include: [
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
      'scripts/**/*.test.ts',
      'tests/**/*.test.ts',
      'mods/**/*.test.ts',
    ],
    setupFiles: ['tests/errorEquality.ts'],
    // `vp test` runs its own copy of Vitest. Inlined, `@effect/vitest` imports that copy.
    server: { deps: { inline: ['@effect/vitest'] } },
  },
});
