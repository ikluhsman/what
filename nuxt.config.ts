// What? — live captions with history. See README.md.
export default defineNuxtConfig({
  compatibilityDate: '2026-11-01',
  ssr: false,
  modules: ['@nuxt/ui', 'nuxt-auth-utils', '@vite-pwa/nuxt'],
  css: ['~/assets/css/main.css'],
  devtools: { enabled: false },

  app: {
    head: {
      title: 'What?',
      htmlAttrs: { lang: 'en' },
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'theme-color', content: '#0b0f14' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-title', content: 'What?' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        { name: 'robots', content: 'noindex, nofollow' }
      ],
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/icon.svg' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
        // @vite-pwa/nuxt builds the manifest but does not link it from the page
        // in SPA mode; without this link browsers never offer to install.
        { rel: 'manifest', href: '/manifest.webmanifest' }
      ]
    }
  },

  // No web fonts are fetched at build or run time; icons are bundled.
  ui: { fonts: false },
  icon: {
    serverBundle: false,
    clientBundle: { scan: true, sizeLimitKb: 512 }
  },
  colorMode: { preference: 'dark', fallback: 'dark' },

  runtimeConfig: {
    // Sealed-cookie session. The sealing secret is NUXT_APP_SECRET (32+ characters).
    session: {
      name: 'what-session',
      maxAge: 60 * 60 * 24 * 90,
      cookie: { sameSite: 'lax' }
    }
  },

  nitro: {
    // WebSocket relay to the local speech container (server/routes/api/stt/stream.ts).
    experimental: { websocket: true },
    // node:sqlite is built into Node 22.13+; nothing native to compile.
    externals: { external: ['node:sqlite'] }
  },

  pwa: {
    registerType: 'autoUpdate',
    manifest: {
      name: 'What?',
      short_name: 'What?',
      description: 'Live captions for conversations, with history.',
      display: 'standalone',
      orientation: 'any',
      background_color: '#0b0f14',
      theme_color: '#0b0f14',
      start_url: '/',
      icons: [
        { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/pwa-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
      ]
    },
    generateSW: {
      navigateFallback: '/',
      navigateFallbackDenylist: [/^\/api\//],
      globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}']
    },
    client: { installPrompt: true },
    devOptions: { enabled: false }
  }
})
