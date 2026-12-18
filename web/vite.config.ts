import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Der Backend-Server liefert web/dist aus. Für die Entwicklung proxyt Vite
// /api an den lokal laufenden FastAPI-Prozess.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false,
    assetsDir: 'assets',
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8099', '/health': 'http://127.0.0.1:8099' },
  },
})
