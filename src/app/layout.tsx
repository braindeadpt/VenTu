import type { Metadata, Viewport } from 'next'
import { GeistSans } from 'geist/font/sans'
import { GeistMono } from 'geist/font/mono'
import { spaceGrotesk } from '@/lib/fonts/display'
import { DEFAULT_OG_IMAGE, SITE_NAME, SITE_URL, SPOT_COUNT } from '@/lib/seo'
import { pipelineSchedule } from '@/lib/dataPipelineSchedule'
import './globals.css'
import '@/styles/v6-fontes.css'
import GoatCounterScript from '@/components/analytics/GoatCounterScript'

/**
 * VenTu Root Layout
 *
 * Geist Sans (body) + Geist Mono (data) + Space Grotesk (display headlines) via
 * the `geist` package (Vercel's official wrapper for Next.js < 15).
 * Zero external requests — subsets are shipped with the build.
 * Variable fonts give us the full weight range in a single file each.
 *
 * CSS variables wired in tailwind.config.ts:
 *   --font-geist-sans → font-sans utility
 *   --font-geist-mono → font-mono utility (tabular-nums for scores)
 */

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#030E18' },
    { media: '(prefers-color-scheme: light)', color: '#EEF4F8' },
  ],
}

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${SITE_NAME} — Condições Náuticas em Portugal`,
    template: `%s | ${SITE_NAME}`,
  },
  description: `${SPOT_COUNT} spots · surf, kitesurf, windsurf em Portugal. Scores, mapa e previsão ${pipelineSchedule('pt')}. Grátis e open source.`,
  applicationName: SITE_NAME,
  creator: 'VenTu',
  publisher: 'VenTu',
  formatDetection: {
    email: false,
    address: false,
    telephone: false,
  },
  other: {
    referrer: 'strict-origin-when-cross-origin',
    'agent:endpoint': '/.well-known/search?q={query}',
  },
  icons: {
    icon: [
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
      { url: '/favicon.svg', type: 'image/svg+xml' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  manifest: '/manifest.json',
  openGraph: {
    type: 'website',
    siteName: SITE_NAME,
    locale: 'pt_PT',
    alternateLocale: ['en_US', 'es_ES', 'de_DE', 'fr_FR'],
    images: [DEFAULT_OG_IMAGE],
  },
  twitter: {
    card: 'summary_large_image',
    images: [DEFAULT_OG_IMAGE.url],
  },
  robots: {
    index: true,
    follow: true,
    'max-image-preview': 'large',
  },
}

const themeScript = `
  (function() {
    var light = false;
    try {
      // Cookie is the portable source of truth (readable by future SSR per
      // request); localStorage is the legacy store - migrated on first visit
      // after this change and kept in sync as a fallback.
      var m = document.cookie.match(/(?:^|; )ventu-theme=(light|dark)(?:;|$)/);
      if (m) light = m[1] === 'light';
      else {
        var t = localStorage.getItem('windspot:theme');
        if (t === 'light') light = true;
        document.cookie = 'ventu-theme=' + (light ? 'light' : 'dark') +
          ';path=/;max-age=31536000;samesite=lax';
      }
    } catch (e) {
      // localStorage/document.cookie podem lançar em modo privado — ignorar.
    }
    if (light) document.documentElement.classList.add('theme-ocean');
  })();
`;

/**
 * Pre-paint Dawn Patrol window (05h–12h, relógio local — o mesmo de
 * `isDawnPatrolWindow`). Carimba `data-dawn-window` no <html> antes do
 * primeiro paint para o slot do Dawn Patrol da home reservar o espaço logo no
 * SSR em vez de aparecer depois da hidratação (CLS).
 */
const dawnWindowScript = `
  (function () {
    try {
      var h = new Date().getHours();
      if (h >= 5 && h < 12) document.documentElement.setAttribute('data-dawn-window', '');
    } catch (e) { /* noop */ }
  })();
`;

/**
 * Pre-paint locale redirect. Only runs on the root `/` (any other path is
 * already locale-prefixed). Priority: localStorage('ventu:locale') →
 * navigator.language → 'pt'. Supported: pt, en, es, de, fr.
 */
const localeRedirectScript = `
  (function () {
    try {
      var path = location.pathname;
      if (path !== '/' && path !== '') return;
      var stored = null;
      // localStorage pode lançar em modo privado — sem locale guardado.
      try { stored = localStorage.getItem('ventu:locale'); } catch (e) { /* private mode */ }
      var navLang = (navigator && (navigator.language || navigator.userLanguage)) || '';
      var pick = String(stored || navLang || 'pt').toLowerCase();
      var supported = { pt: 1, en: 1, es: 1, de: 1, fr: 1 };
      var locale = 'pt';
      var hasPick = !!(stored || navLang);
      if (supported[pick]) locale = pick;
      else {
        var prefix = pick.slice(0, 2);
        if (supported[prefix]) locale = prefix;
        else locale = hasPick ? 'en' : 'pt';
      }
      var target = '/' + locale + '/';
      if (path !== target) location.replace(target);
    } catch (e) {
      location.replace('/pt/');
    }
  })();
`;

/**
 * React warns in dev when a render produces `<script>` — the layout only
 * re-renders client-side on hydration recovery, and there the script must
 * not execute. `text/plain` on the client makes it inert;
 * `suppressHydrationWarning` covers the type attribute diff.
 */
function InlineScript({ html }: { html: string }) {
  return (
    <script
      type={typeof window === 'undefined' ? 'text/javascript' : 'text/plain'}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html
      lang="pt-PT"
      className={`${GeistSans.variable} ${GeistMono.variable} ${spaceGrotesk.variable}`}
      suppressHydrationWarning
    >
      <head>
        <InlineScript html={localeRedirectScript} />
        <InlineScript html={themeScript} />
        <InlineScript html={dawnWindowScript} />
      </head>
      <body className="min-h-screen bg-bg-base text-fg font-sans antialiased">
        {children}
        <GoatCounterScript />
      </body>
    </html>
  )
}
