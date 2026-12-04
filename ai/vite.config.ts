// SPDX-License-Identifier: Apache-2.0

import react from '@vitejs/plugin-react-swc';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
const proxy = {
  '/api': {target: 'http://127.0.0.1:3003', changeOrigin: true},
};

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 3002,
    strictPort: true,
    allowedHosts: ['subulate-first-charmain.ngrok-free.dev'],
    proxy,
  },
  preview: {host: '127.0.0.1', port: 3002, strictPort: true, proxy},
  resolve: {
    alias: {'@': fileURLToPath(new URL('./src', import.meta.url))},
    dedupe: [
      'react',
      'react-dom',
      '@mui/material',
      '@emotion/react',
      '@emotion/styled',
    ],
  },
  define: {global: 'globalThis'},
});
