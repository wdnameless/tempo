import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['__tests__/**/*.test.ts'],
    environment: 'node',
  },
  resolve: {
    alias: {
      obsidian: path.resolve(__dirname, '__tests__/obsidianMock.ts'),
    },
  },
});
