import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// Multi-page app. Every backend is reached through same-origin proxies so the browser never needs
// cross-origin credentials and the phone PWA works from one origin.
//   /engine  -> scenario engine (observer instrumentation, replay files)   :8790
//   /server  -> Spring Boot cloud (patrol REST + STOMP)                     :8080
//   /mqtt    -> local MQTT over WebSocket (observer read-only, phone bridge) :9001
const ENGINE = process.env.ENGINE_URL ?? 'http://127.0.0.1:8790';
const SERVER = process.env.SERVER_URL ?? 'http://127.0.0.1:8080';
const MQTT_WS = process.env.MQTT_WS_URL ?? 'ws://127.0.0.1:9001';

const proxy = {
  '/engine': { target: ENGINE, changeOrigin: true, rewrite: (p: string) => p.replace(/^\/engine/, '') },
  '/server/ws': { target: SERVER.replace('http', 'ws'), ws: true, changeOrigin: true, rewrite: (p: string) => p.replace(/^\/server/, '') },
  '/server': { target: SERVER, changeOrigin: true, rewrite: (p: string) => p.replace(/^\/server/, '') },
  '/mqtt': { target: MQTT_WS, ws: true, changeOrigin: true, rewrite: () => '/' },
};

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@shared': resolve(__dirname, '../shared') } },
  server: { host: '127.0.0.1', port: 5199, strictPort: true, proxy, fs: { allow: [resolve(__dirname, '..')] } },
  preview: { host: '127.0.0.1', port: 5199, strictPort: true, proxy },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      input: {
        observer: resolve(__dirname, 'index.html'),
        patrol: resolve(__dirname, 'patrol.html'),
        phone: resolve(__dirname, 'phone.html'),
        compare: resolve(__dirname, 'compare.html'),
        director: resolve(__dirname, 'director.html'),
      },
    },
  },
});
