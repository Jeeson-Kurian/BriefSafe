import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        // Keep the Firebase SDK in its own cached chunk. The function form works
        // with Rollup (Vite 7) and Rolldown (Vite 8), which no longer accepts
        // the object form. The OCR engine is loaded on demand in its own chunk.
        manualChunks(id: string) {
          return /[\\/]node_modules[\\/](?:firebase|@firebase)[\\/]/.test(id) ? 'firebase' : undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
  },
});
