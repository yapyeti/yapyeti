// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Integration tests boot the built API and need Postgres and Redis: see vitest.integration.config.ts.
    exclude: [...configDefaults.exclude, 'test/integration/**'],
    environment: 'node',
    // Loading the services of the API takes seconds when the machine is busy.
    testTimeout: 20_000,
    // To look for the tests that a stop of the machine breaks.
    setupFiles: process.env.STOP_MACHINE_AT ? ['./test/support/stopped-machine.ts'] : [],
    // Redis is on by default: the unit tests never open a connection to one that runs on this machine.
    env: { CACHE_REDIS_ENABLED: 'false' },
  },
  resolve: {
    alias: [
      { find: /^@prisma\/client$/, replacement: root('./prisma/generated/client/client.ts') },
      // The MCP server uses the package, which the tests do not install.
      { find: '@yapyeti/sdk', replacement: root('./sdk/typescript/src/index.ts') },
      { find: '@api', replacement: root('./src/api') },
      { find: '@cache', replacement: root('./src/cache') },
      { find: '@config', replacement: root('./src/config') },
      { find: '@exceptions', replacement: root('./src/exceptions') },
      { find: '@libs', replacement: root('./src/libs') },
      { find: '@utils', replacement: root('./src/utils') },
      { find: '@validate', replacement: root('./src/validate') },
    ],
  },
});
