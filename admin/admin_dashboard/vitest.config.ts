import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.ts';

export default defineConfig((env) =>
  mergeConfig(viteConfig(env), {
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      // Nairobi time is EAT (UTC+3) whatever the machine's zone; formatting must not depend on it.
      env: { TZ: 'UTC' },
      restoreMocks: true,
      // Room for the 5 s waits above (tests normally take well under a second each).
      testTimeout: 30_000,
      // At most two test files at once: on slower machines more parallel files starve the
      // heaviest pages of CPU and their first load times out (the same tests pass alone).
      maxWorkers: 2,
    },
  }),
);
