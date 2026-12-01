import type { Metadata } from 'next';
import Link from 'next/link';
import { buildOrganizationJsonLd, buildRootMetadata } from '@/lib/seo';
import RootLocaleRedirect from '@/components/RootLocaleRedirect';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import { getTranslation } from '@/lib/i18n';
import { jsonLdHtml } from '@/lib/jsonLd';

export const metadata: Metadata = buildRootMetadata();

const localeLinks = [
  { href: '/pt/', label: 'Português', primary: true },
  { href: '/en/', label: 'English', primary: false },
  { href: '/es/', label: 'Español', primary: false },
  { href: '/de/', label: 'Deutsch', primary: false },
  { href: '/fr/', label: 'Français', primary: false },
] as const;

const textLinkClass =
  'inline-flex min-h-[44px] items-center text-sm font-medium text-fg-muted underline underline-offset-4 transition-colors hover:text-fg md:min-h-0';

/**
 * The redirect-to-locale logic runs as an inline script in the root layout
 * `<head>` (see src/app/layout.tsx); RootLocaleRedirect is the hydration-time
 * safety net. Unlike a metadata-only shell, this page remains a useful static
 * document for crawlers, agents and browsers with JavaScript disabled: the
 * locale picker, contact and About link are real server-rendered HTML.
 */
export default function RootPage() {
  const t = getTranslation('pt');
  const organizationJsonLd = buildOrganizationJsonLd('pt');

  return (
    <main className="flex min-h-screen items-center justify-center bg-bg-base px-4 py-12 text-fg">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdHtml(organizationJsonLd) }}
      />
      <RootLocaleRedirect />

      <Card variant="card-1" padding={false} className="w-full max-w-2xl p-6 text-center sm:p-8">
        <div className="space-y-8">
          <div className="space-y-3">
            <p className="font-mono text-sm text-fg-subtle">ventu.surf</p>
            <h1 className="font-display text-5xl font-black italic uppercase tracking-tight text-fg">
              Ven<span className="text-[var(--sol)]">Tu</span>
            </h1>
            <p className="mx-auto max-w-xl text-lg leading-relaxed text-fg-muted">
              Condições náuticas em Portugal — surf, kitesurf, windsurf. Grátis e open source.
            </p>
          </div>

          <nav aria-label={t.nav.chooseLanguage} className="space-y-4">
            <p className="text-sm text-fg-subtle">{t.nav.chooseLanguage}</p>
            <ul className="flex flex-wrap justify-center gap-3">
              {localeLinks.map((link) => (
                <li key={link.href}>
                  <Button
                    href={link.href}
                    variant={link.primary ? 'primary' : 'secondary'}
                    size="md"
                  >
                    {link.label}
                  </Button>
                </li>
              ))}
            </ul>
          </nav>

          <footer className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 border-t border-divider pt-6">
            <Link href="/pt/about/" className={textLinkClass}>
              {t.nav.about}
            </Link>
            <span className="inline-flex flex-wrap items-center gap-x-1 text-sm text-fg-subtle">
              {t.footer.contact}:
              <a href="mailto:contacto@ventu.surf" className={textLinkClass}>
                contacto@ventu.surf
              </a>
            </span>
          </footer>
        </div>
      </Card>
    </main>
  );
}
