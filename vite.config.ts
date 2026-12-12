import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import tailwindcss from '@tailwindcss/vite';

/**
 * Chunks reached only through Mermaid's dynamic `import()` (summary diagrams, several MB). They stay out of the
 * service worker's precache, so installing the app does not download them; the runtime cache below keeps them for
 * offline use once a diagram has been shown. Every other chunk, including other dynamic imports, stays precached.
 */
const lazyChunks = new Set<string>();
const collectLazyChunks: Plugin = {
  name: 'collect-lazy-chunks',
  apply: 'build',
  generateBundle(_options, bundle) {
    const eager = new Set<string>();
    const visit = (fileName: string) => {
      const chunk = bundle[fileName];
      if (eager.has(fileName) || chunk?.type !== 'chunk') return;
      eager.add(fileName);
      chunk.imports.forEach(visit);
      // Follow the app's own dynamic imports (e.g. workbox-window), but not into Mermaid.
      for (const target of chunk.dynamicImports) {
        const imported = bundle[target];
        if (imported?.type === 'chunk' && !mermaid.test(imported.facadeModuleId ?? '')) visit(target);
      }
    };
    const mermaid = /[\\/]node_modules[\\/]mermaid[\\/]/;
    for (const chunk of Object.values(bundle)) if (chunk.type === 'chunk' && chunk.isEntry) visit(chunk.fileName);
    lazyChunks.clear();
    for (const chunk of Object.values(bundle)) if (chunk.type === 'chunk' && !eager.has(chunk.fileName)) lazyChunks.add(chunk.fileName);
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), collectLazyChunks, VitePWA({
    registerType: 'prompt',
    manifest: { name: 'Feedrafter', short_name: 'Feedrafter', start_url: '/', display: 'standalone', background_color: '#f4f6f3', theme_color: '#173d34', icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }, { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }, { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }] },
    workbox: {
      globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
      manifestTransforms: [async entries => ({ manifest: entries.filter(entry => !lazyChunks.has(entry.url)), warnings: [] })],
      navigateFallback: '/index.html',
      navigateFallbackDenylist: [/^\/api(?:\/|$)/, /^\/events(?:\/|$)/],
      // File names carry a content hash, so a cached lazy chunk never goes stale.
      runtimeCaching: [{ urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/assets/') && url.pathname.endsWith('.js'), handler: 'CacheFirst', options: { cacheName: 'lazy-assets', expiration: { maxEntries: 150 } } }],
    },
  })],
  build: { outDir: 'dist/web', emptyOutDir: true },
});
