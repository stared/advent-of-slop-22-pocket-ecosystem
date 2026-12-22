import { defineConfig } from 'vite';

export default defineConfig({
  // Relative links, so the build works under https://<you>.github.io/<repository>/ whatever the repository is called.
  base: './',
  // three.js alone is over the default limit.
  build: { chunkSizeWarningLimit: 900 },
});
