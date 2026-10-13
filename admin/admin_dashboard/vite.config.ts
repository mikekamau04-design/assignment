import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [react()],
    server: {
      port: 5173,
      strictPort: true,
      // In development the dashboard calls /api on its own origin and Vite forwards it
      // to the backend, so the browser never makes a cross-origin request.
      proxy: {
        '/api': { target: env.VITE_DEV_API_TARGET || 'http://localhost:4000', changeOrigin: true },
        // Live events (WebSocket).
        '/socket.io': { target: env.VITE_DEV_API_TARGET || 'http://localhost:4000', changeOrigin: true, ws: true },
      },
    },
  };
});
