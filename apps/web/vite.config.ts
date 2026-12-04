import { createRequire } from 'node:module';
import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { SvelteKitPWA } from '@vite-pwa/sveltekit';
import { defineConfig } from 'vite';

const require = createRequire(import.meta.url);
const svelteKitPwaRequire = createRequire(require.resolve('@vite-pwa/sveltekit'));
const vitePluginPwaRequire = createRequire(svelteKitPwaRequire.resolve('vite-plugin-pwa'));
const workboxWindowPath = vitePluginPwaRequire.resolve('workbox-window');

export default defineConfig({
  resolve: {
    alias: {
      'workbox-window': workboxWindowPath
    }
  },
  plugins: [
    tailwindcss(),
    sveltekit(),
    SvelteKitPWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'fin4ncy — Finanças Pessoais IA-First',
        short_name: 'fin4ncy',
        description:
          'Sistema financeiro pessoal IA-first e Mobile-first com categorização inteligente.',
        start_url: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#0f172a',
        theme_color: '#4f46e5',
        lang: 'pt-BR',
        icons: [
          {
            src: '/icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable'
          }
        ],
        shortcuts: [
          {
            name: 'Novo lançamento',
            short_name: 'Novo',
            description: 'Abrir Quick-Add de despesa ou receita',
            url: '/?quickAdd=1'
          },
          {
            name: 'Extrato',
            short_name: 'Extrato',
            description: 'Consultar e categorizar transações',
            url: '/transactions'
          }
        ]
      },
      workbox: {
        globPatterns: ['client/**/*.{js,css,ico,png,svg,webp,woff,woff2}'],
        globIgnores: ['**/api/**'],
        navigateFallback: '/offline',
        navigateFallbackDenylist: [/^\/api\//, /^\/health$/]
      }
    })
  ]
});
