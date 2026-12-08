import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: 'frontend',
  build: {
    outDir: '../dist', emptyOutDir: true,
    rollupOptions: {
      input: ['index.html', 'model-test.html', 'call.html'].map(file => fileURLToPath(new URL('./frontend/' + file, import.meta.url))),
    },
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8773',
      '/openapi.json': 'http://127.0.0.1:8773',
      '/media': 'http://127.0.0.1:8773',
      '/screenings': 'http://127.0.0.1:8773',
    },
  },
});
