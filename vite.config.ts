import { format, lint, react, vitest } from '@sqve/stomme-ts-style';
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
  },
});
