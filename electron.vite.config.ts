import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

// La politique de sécurité n'est posée qu'à la compilation : le serveur de
// développement injecte des scripts en ligne.
const csp: Plugin = {
  name: 'gm-csp',
  apply: 'build',
  transformIndexHtml: () => [{
    tag: 'meta',
    injectTo: 'head-prepend',
    attrs: {
      'http-equiv': 'Content-Security-Policy',
      content: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; "
        + "img-src 'self' gm-asset: data: blob:; media-src 'self' gm-asset: blob:; connect-src 'self' gm-asset: data: blob:; font-src 'self' data:",
    },
  }],
};

export default defineConfig({
  // server : le mode web, sans Electron (voir src/main/server.ts).
  // Le code partagé reste dans out/main : appRoot (src/core/paths.ts) se repère depuis ce dossier.
  main: {
    build: {
      rollupOptions: {
        input: { index: 'src/main/index.ts', server: 'src/main/server.ts' },
        output: { chunkFileNames: '[name]-[hash].js' },
      },
    },
  },
  preload: {
    // Un preload sandboxé doit être en CommonJS.
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: { plugins: [react(), csp] },
});
