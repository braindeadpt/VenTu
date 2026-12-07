import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import MapSeaModeSwitch, { MAP_SEA_MODES } from '../components/MapSeaModeSwitch';
import { MobileScaleBar } from '../../SeaFieldLegend';
import { defaultDesktopSeaModeForSport } from '../../mapHudPrefs';
import { mapUiLayers } from '@/lib/translations/mapUi/layers';

/**
 * Selector «Vento | Ondulação | Nenhum» do /mapa — contrato de acessibilidade
 * (WAI-ARIA radio group) e traduções nas 5 línguas.
 */
const labels = { group: 'Camada sobre o mar', wind: 'Vento', swell: 'Ondulação', sst: 'Água', none: 'Nenhum' };

function render(value: 'wind' | 'swell' | 'sst' | 'none', compact = false) {
  return renderToStaticMarkup(createElement(MapSeaModeSwitch, { value, onChange: () => {}, labels, compact }));
}

describe('MapSeaModeSwitch', () => {
  it('é um radiogroup com nome e quatro radios na ordem canónica', () => {
    const html = render('wind');
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Camada sobre o mar"');
    expect((html.match(/role="radio"/g) ?? []).length).toBe(4);
    const order = MAP_SEA_MODES.map((m) => html.indexOf(`data-map-sea-mode-option="${m}"`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html.indexOf('Vento')).toBeLessThan(html.indexOf('Ondulação'));
    expect(html.indexOf('Ondulação')).toBeLessThan(html.indexOf('Água'));
    expect(html.indexOf('Água')).toBeLessThan(html.indexOf('Nenhum'));
  });

  it('só o seleccionado está marcado e entra no Tab (tabindex itinerante)', () => {
    for (const mode of MAP_SEA_MODES) {
      const html = render(mode);
      expect(html).toContain(`data-map-sea-mode="${mode}"`);
      expect((html.match(/aria-checked="true"/g) ?? []).length).toBe(1);
      expect((html.match(/tabindex="0"/g) ?? []).length).toBe(1);
      expect((html.match(/tabindex="-1"/g) ?? []).length).toBe(3);
      const sel = html.indexOf(`data-map-sea-mode-option="${mode}"`);
      const btn = html.slice(html.lastIndexOf('<button', sel), html.indexOf('>', sel));
      expect(btn).toContain('aria-checked="true"');
      expect(btn).toContain('tabindex="0"');
    }
  });

  it('modo compacto mobile renderiza pill trigger com o modo activo', () => {
    const html = render('sst', true);
    expect(html).toContain('data-map-sea-mode-compact');
    expect(html).toContain('data-map-sea-mode-trigger');
    expect(html).toContain('Água');
    expect(html).toContain('aria-expanded="false"');
  });

  it('tem rótulos nas 5 línguas', () => {
    for (const loc of ['pt', 'en', 'es', 'de', 'fr'] as const) {
      const l = mapUiLayers[loc];
      for (const k of ['seaModeGroup', 'seaModeWind', 'seaModeWater', 'seaModeNone', 'layerSwell'] as const) {
        expect(typeof l[k], `${loc}.${k}`).toBe('string');
        expect(l[k].length, `${loc}.${k}`).toBeGreaterThan(1);
      }
    }
    expect(mapUiLayers.pt.seaModeWind).toBe('Vento');
    expect(mapUiLayers.pt.layerSwell).toBe('Ondulação');
    expect(mapUiLayers.pt.seaModeWater).toBe('Água');
    expect(mapUiLayers.pt.seaModeNone).toBe('Nenhum');
  });

  it('desktop acompanha a modalidade: surf/bodyboard → ondulação, restantes → vento', () => {
    expect(defaultDesktopSeaModeForSport('surf')).toBe('swell');
    expect(defaultDesktopSeaModeForSport('bodyboard')).toBe('swell');
    expect(defaultDesktopSeaModeForSport('kitesurf')).toBe('wind');
    expect(defaultDesktopSeaModeForSport('windsurf')).toBe('wind');
    expect(defaultDesktopSeaModeForSport('foil')).toBe('wind');
    expect(defaultDesktopSeaModeForSport('all')).toBe('wind');
  });

  it('MobileScaleBar renderiza barra horizontal compacta para a camada activa e nada quando limpo', () => {
    const empty = renderToStaticMarkup(createElement(MobileScaleBar, { locale: 'pt' }));
    expect(empty).toBe('');
    const sst = renderToStaticMarkup(
      createElement(MobileScaleBar, {
        locale: 'pt',
        sstVisible: true,
        sstTitle: 'Água — °C',
        sstRange: { min: 15.2, max: 21.4 },
        seaLegendCopy: mapUiLayers.pt,
      }),
    );
    expect(sst).toContain('data-map-mobile-scale-bar="sst"');
    expect(sst).toContain('13°');
    expect(sst).toContain('25+°');
    expect(sst).toContain('15,2–21,4°C');
  });
});
