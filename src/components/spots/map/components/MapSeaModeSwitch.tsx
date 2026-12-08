'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/cn';

/**
 * Selector «Vento | Ondulação | Água | Nenhum» — sempre visível no topo-centro
 * do /mapa. Liga uma camada de campo de cada vez: todas pintam o mar inteiro e
 * a legenda segue a escolha. Em mobile (`compact`), recolhe numa pill única
 * com popover curto para libertar o topo do ecrã.
 *
 * Acessibilidade: role="radiogroup" + role="radio" com aria-checked,
 * tabindex itinerante (só o activo entra no Tab), setas ←/→/↑/↓, Home/End
 * (padrão WAI-ARIA radio group), alvos ≥ 44 px de altura no mobile.
 */
export type MapSeaMode = 'wind' | 'swell' | 'sst' | 'none';

export const MAP_SEA_MODES: readonly MapSeaMode[] = ['wind', 'swell', 'sst', 'none'] as const;

export interface MapSeaModeLabels {
  group: string;
  wind: string;
  swell: string;
  sst: string;
  none: string;
}

export default function MapSeaModeSwitch({
  value,
  onChange,
  labels,
  compact = false,
  className,
}: {
  value: MapSeaMode;
  onChange: (mode: MapSeaMode) => void;
  labels: MapSeaModeLabels;
  compact?: boolean;
  className?: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!compact || !open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onEsc);
    };
  }, [compact, open]);

  const move = (to: number) => {
    const n = MAP_SEA_MODES.length;
    const i = ((to % n) + n) % n;
    onChange(MAP_SEA_MODES[i]);
    refs.current[i]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        e.preventDefault();
        move(i + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        e.preventDefault();
        move(i - 1);
        break;
      case 'Home':
        e.preventDefault();
        move(0);
        break;
      case 'End':
        e.preventDefault();
        move(MAP_SEA_MODES.length - 1);
        break;
      default:
        break;
    }
  };

  if (compact) {
    return (
      <div ref={wrapRef} className={cn('relative inline-flex flex-col items-start', className)} data-map-sea-mode={value} data-map-sea-mode-compact>
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="true"
          aria-expanded={open}
          aria-label={`${labels.group}: ${labels[value]}`}
          data-map-sea-mode-trigger
          onClick={() => setOpen((v) => !v)}
          className={cn(
            'inline-flex h-11 items-center gap-1 whitespace-nowrap rounded-pill border border-divider bg-bg-elevated px-3 text-[13px] font-semibold shadow-card',
            'transition-colors duration-150 motion-reduce:transition-none',
            value !== 'none' ? 'text-fg' : 'text-fg-muted',
          )}
        >
          <span>{labels[value]}</span>
          <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-fg-subtle transition-transform duration-150', open && 'rotate-180')} aria-hidden />
        </button>
        {open && (
          <div
            role="radiogroup"
            aria-label={labels.group}
            data-map-sea-mode-popover
            className="absolute top-[calc(100%+6px)] left-0 z-[1160] flex flex-col gap-1 min-w-[156px] rounded-card border border-divider bg-bg-elevated p-1.5 shadow-card"
          >
            {MAP_SEA_MODES.map((mode, i) => {
              const active = value === mode;
              return (
                <button
                  key={mode}
                  ref={(el) => {
                    refs.current[i] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  data-map-sea-mode-option={mode}
                  onClick={() => {
                    onChange(mode);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  onKeyDown={(e) => onKeyDown(e, i)}
                  className={cn(
                    'flex min-h-[44px] w-full items-center justify-between rounded-xl px-3.5 text-[13px] font-medium text-left',
                    'transition-colors duration-150 motion-reduce:transition-none',
                    active
                      ? 'bg-accent font-semibold text-bg-base'
                      : 'text-fg-muted hover:bg-surface-2/[0.08] hover:text-fg',
                  )}
                >
                  {labels[mode]}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label={labels.group}
      data-map-sea-mode={value}
      className={cn(
        'inline-flex h-11 items-center gap-0.5 rounded-pill border border-divider bg-bg-elevated p-1 shadow-card',
        className,
      )}
    >
      {MAP_SEA_MODES.map((mode, i) => {
        const active = value === mode;
        return (
          <button
            key={mode}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            data-map-sea-mode-option={mode}
            onClick={() => onChange(mode)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              'relative h-9 min-w-[44px] whitespace-nowrap rounded-pill px-3 text-[13px] font-medium',
              'transition-colors duration-150 motion-reduce:transition-none',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-bg-elevated',
              // alvo de toque ≥ 44 px sem engrossar a pill (pseudo-área)
              "after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']",
              active
                ? 'bg-accent font-semibold text-bg-base'
                : 'text-fg-muted hover:bg-surface-2/[0.08] hover:text-fg',
            )}
          >
            {labels[mode]}
          </button>
        );
      })}
    </div>
  );
}
