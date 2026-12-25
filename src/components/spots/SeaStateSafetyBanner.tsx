'use client';

import { DATE_LOCALE } from '@/lib/dataFreshness';
import { getTranslation } from '@/lib/i18n';
import { AlertTriangle, Clock, Waves } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useIpmaWarnings } from '@/hooks/useIpmaWarnings';
import {
  seaStateWarningForSpot,
  warningLevelLabel,
  warningTypeLabel,
  warningsAreStale,
  warningsSourceLabel,
} from '@/lib/ipmaWarnings';

function formatEndDate(iso: string | undefined, locale: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(DATE_LOCALE[locale] ?? 'en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Lisbon',
  });
}

/**
 * Dangerous-sea safety banner — shown directly in the spot hero when there is
 * an active Agitação Marítima (sea state) warning for the spot. Renders null
 * otherwise, so the hero layout is untouched on normal days.
 *
 * Sem aviso em vigor mas com a leitura velha (> 6 h) mostra que os avisos estão
 * desactualizados: o silêncio aqui lia-se como «mar sem perigo».
 */
export default function SeaStateSafetyBanner({
  spotId,
  locale,
}: {
  spotId: string;
  locale: string;
}) {
  const isPt = locale === 'pt';
  const warningsData = useIpmaWarnings();
  const warning = seaStateWarningForSpot(warningsData, spotId);
  if (!warning) {
    if (!warningsData || !warningsAreStale(warningsData)) return null;
    const t = getTranslation(locale).spotsUi;
    return (
      <div
        role="status"
        data-faixa="desactualizado"
        data-testid="sea-warnings-stale"
        className="relative z-[5] border-b border-alert-warn/40 bg-alert-warn/10"
      >
        <div className="max-w-6xl mx-auto px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span data-faixa-t className="inline-flex items-center gap-1.5 font-semibold text-sm sm:text-base">
            <Clock className="w-5 h-5 shrink-0" aria-hidden />
            {t.warningsStaleTitle}
          </span>
          <span data-faixa-meta className="text-meta-sm text-fg-muted">
            {t.warningsStaleBody.replace('{date}', formatEndDate(warningsData.fetchedAt, locale) || '—')}
          </span>
        </div>
      </div>
    );
  }

  const level = warning.level;
  const levelLabel = warningLevelLabel(level, locale);

  const bannerTone =
    level === 'red'
      ? 'border-alert-danger/40 bg-alert-danger/10'
      : level === 'orange'
        ? 'border-alert-warn/40 bg-alert-warn/10'
        : 'border-score-fair/40 bg-score-fair/10';

  const headlineTone =
    level === 'red'
      ? 'text-alert-danger'
      : level === 'orange'
        ? 'text-alert-warn'
        : 'text-score-fair';

  return (
    <div
      role="alert"
      data-faixa="perigo"
      data-nivel={level}
      className={cn(
        'relative z-[5] border-b backdrop-blur-sm',
        bannerTone,
      )}
    >
      <div className="max-w-6xl mx-auto px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span
          data-faixa-t
          className={cn(
            'inline-flex items-center gap-1.5 font-display font-bold text-sm sm:text-base',
            headlineTone,
          )}
        >
          <Waves className="w-5 h-5 shrink-0" aria-hidden />
          {getTranslation(locale).spotsUi.dangerousSeaNoSurf}
        </span>
        <span data-faixa-meta className="text-meta-sm text-fg-muted flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="inline-flex items-center gap-1 font-medium">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
            {warningTypeLabel(warning.type, locale)} · <span data-faixa-nivel>{levelLabel}</span>
          </span>
          {warning.endTime && (
            <span>
              {getTranslation(locale).spotsUi.untilWord.replace('{date}', formatEndDate(warning.endTime, locale))}
            </span>
          )}
          <span>
            {getTranslation(locale).ipmaWarnings.sourceWord}: {warningsSourceLabel(warningsData, locale)}
          </span>
        </span>
      </div>
    </div>
  );
}
