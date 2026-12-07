import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { interceptMapHours, interceptRadar, interceptIhBuoys, interceptWmoBuoys } from './helpers/conditions';
import { openMapLayersMenu, preseedWindRingLegend } from './helpers/map-setup';
import { waitHydrated } from './helpers/hydration';
import { expectTopmostHit } from './helpers/hit-test';
import { expandMapHudFilters } from './helpers/map-hud';

/**
 * Superfícies de exploração do /mapa — garantias consolidadas num único
 * ficheiro (substitui o spec do HUD «Modo Explorar»; a superfície mobile é
 * agora o bottom sheet de 3 estados e a desktop o painel lateral — mockup
 * aprovado, variante A).
 *
 * Secções:
 *  1. Painel desktop — nasce aberto, colapsa para o rail e volta; «Só a
 *     bombar» existe UMA vez (saiu da toolbar); legenda única.
 *  2. Alvos de toque (WCAG 2.5.8) — pills e toggles ≥44px nas duas
 *     superfícies; densidade 36px só em rato puro (decisão V3′).
 *  3. Overflow / scroll / hit-test — as linhas de pills rolam dentro do
 *     sheet em 360px (edge-fade, nunca clipping); os toggles de camadas são
 *     o elemento de topo no estado «half» e persistem entre recargas.
 *  4. Time track (scrub) — deep links ?hours/?t, scrub 08h→17h muda o score,
 *     mobile incluído (o trilho vive no «half» do sheet / no painel).
 *  5. Chip de estado da camada de boias — alvo ≥44px, aria-expanded,
 *     popover contido no viewport, Escape/clique-fora fecham e o
 *     «Ver no mapa» (estado stale) activa a camada.
 */

const SPORTS = ['surf', 'kitesurf', 'windsurf', 'wakeboard', 'bodyboard', 'sup', 'foil'] as const;

/**
 * 16 steps × 3 h ancorados em AGORA (wall time Europe/Lisbon). Index 0 =
 * passo corrente; a grelha mantém horas ≡2 (mod 3) — como o original
 * 08h→17h — por isso 17:00 existe sempre e `?t=18` aterra lá (17 < 20).
 * A fixture fixa 2026-09-03 apodrecia com o calendário: passado o fim da
 * série, «Agora» caía no último passo e os testes rebentavam sem tocar no
 * código (achado na Fase 3, 2026-10-05).
 */
const lisbonNowParts = Object.fromEntries(
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  })
    .formatToParts(new Date())
    .filter((x) => x.type !== 'literal')
    .map((x) => [x.type, x.value]),
);
const currentLisbonHour = Number(lisbonNowParts.hour);
// Passos desde a hora ≡2 mod3 mais recente (0–2). Se recuar atravessa a
// meia-noite, o índice 0 pertence ao dia civil anterior em Lisboa.
const hoursBack = (currentLisbonHour - 2 + 24) % 3;
const startLisbonHour = (currentLisbonHour - hoursBack + 24) % 24;
const startDayOffset = currentLisbonHour - hoursBack < 0 ? -1 : 0;
const TIMES = Array.from({ length: 16 }, (_, i) => {
  const total = startLisbonHour + i * 3;
  const dayOffset = startDayOffset + Math.floor(total / 24);
  const hh = String(total % 24).padStart(2, '0');
  const day = new Date(
    Date.UTC(
      Number(lisbonNowParts.year),
      Number(lisbonNowParts.month) - 1,
      Number(lisbonNowParts.day) + dayOffset,
    ),
  );
  return `${day.toISOString().slice(0, 10)}T${hh}:00`;
});
/** Etiqueta «HH:MM» do passo — a hora da string naive é a própria label. */
const hhmm = (index: number) => TIMES[index].slice(-5);

function series(at: Record<number, number>, fill = 40): number[] {
  return TIMES.map((_, i) => at[i] ?? fill);
}

function spotRow(at: Record<number, number>, fill = 40) {
  const s = series(at, fill);
  const row: Record<string, number[]> = { best: s };
  for (const sport of SPORTS) row[sport] = s;
  return row;
}

/**
 * Fixture mínima — a que os specs originais do time track usavam (sem
 * correntes/SST): mantém a linha do track leve e determinística.
 */
const MAP_HOURS_MINIMAL_STUB = {
  generatedAt: new Date().toISOString(),
  stepHours: 3,
  times: TIMES,
  sports: SPORTS,
  spots: {
    nazare: spotRow({ 0: 20, 3: 88 }),
  },
};

/** Índice do passo das 17:00 dentro da grelha ancorada — já não é sempre 3. */
const IDX_17 = ((17 - startLisbonHour + 24) % 24) / 3;
/**
 * Variante para o deep link `?t=18`: o 88 tem de estar no índice do passo
 * das 17:00 (o passo que `indexForHourOfDay` escolhe), onde quer que ele
 * caia na grelha ancorada em agora — inclusive no índice 0.
 */
const MAP_HOURS_T18_STUB = {
  ...MAP_HOURS_MINIMAL_STUB,
  spots: { nazare: spotRow({ [IDX_17]: 88 }) },
};

/**
 * Fixture com correntes + SST → os toggles de camadas nascem disponíveis
 * (não disabled) na secção de hit-test dos toggles.
 */
const MAP_HOURS_STUB = {
  generatedAt: new Date().toISOString(),
  stepHours: 3,
  times: TIMES,
  sports: SPORTS,
  spots: {
    nazare: spotRow({ 0: 20, 3: 88 }),
  },
  currents: {
    nazare: { spd: TIMES.map(() => 0.2), dir: TIMES.map(() => 190) },
  },
  sst: {
    nazare: series({}),
  },
};

/** IH sem key + WMO em baixo → chip de estado da camada de boias visível. */
const IH_NO_KEY = {
  fetchedAt: new Date().toISOString(),
  apiKeyConfigured: false,
  hasWaveData: false,
  stations: {},
};
const WMO_DOWN = { buoys: {}, hasWaveData: false, day: '20260815' };
/** IH com leitura antiga (>3h) + WMO antigo → estado stale («Ver no mapa»). */
const STALE_ISO = new Date(Date.now() - 12 * 3_600_000).toISOString();
const IH_STALE = {
  apiKeyConfigured: true,
  hasWaveData: true,
  stations: { 4: { status: 'active', latest: { date: STALE_ISO } } },
};
const WMO_STALE = {
  buoys: {
    6200084: { code: '6200084', name: 'Cabo Silleiro', latest: { date: STALE_ISO } },
  },
  hasWaveData: true,
  day: '20260815',
};

const RADAR_STUB = {
  source: 'ipma-radar',
  fetchedAt: '2026-08-15T01:05:00.000Z',
  frameTime: '2026-08-15T01:00:00.000Z',
  framePath: 'pcr-2026-08-15T0100.png',
  imagePath: 'radar/ipma-radar.png',
  frames: [
    {
      frameTime: '2026-08-15T01:00:00.000Z',
      framePath: 'pcr-2026-08-15T0100.png',
      imagePath: 'radar/frames/pcr-2026-08-15T0100.png',
    },
  ],
  bounds: { south: 34.011513, west: -12.454795, north: 43.792862, east: -4.345465 },
  attribution: 'IPMA',
};

async function openMapa(
  page: Page,
  opts: {
    query?: string;
    radar?: boolean;
    layers?: boolean;
    buoy?: 'noKey' | 'stale';
    hoursStub?: typeof MAP_HOURS_MINIMAL_STUB;
  } = {},
): Promise<void> {
  await preseedWindRingLegend(page);
  await page.addInitScript(() => {
    localStorage.setItem('ventu.map.cluster', '0');
  });
  await interceptMapHours(page, opts.hoursStub ?? (opts.layers ? MAP_HOURS_STUB : MAP_HOURS_MINIMAL_STUB));
  if (opts.radar) await interceptRadar(page, RADAR_STUB);
  if (opts.buoy === 'noKey') {
    await interceptIhBuoys(page, IH_NO_KEY);
    await interceptWmoBuoys(page, WMO_DOWN);
  } else if (opts.buoy === 'stale') {
    await interceptIhBuoys(page, IH_STALE);
    await interceptWmoBuoys(page, WMO_STALE);
  }
  await page.goto(`/pt/mapa/${opts.query ?? ''}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  });
  await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
  await waitHydrated(page);
}

async function expectMinTargetSize(
  locator: ReturnType<Page['locator']>,
  label: string,
) {
  const box = await locator.boundingBox();
  expect(box, `${label} deveria ter caixa mensurável`).not.toBeNull();
  expect(box!.width, `${label} largura`).toBeGreaterThanOrEqual(44);
  expect(box!.height, `${label} altura`).toBeGreaterThanOrEqual(44);
}

/**
 * Score do marcador da Nazaré com retry: o marcador pode renderizar antes do
 * stub das 48h ser aplicado (score de fallback) e só re-renderiza quando os
 * dados chegam — ler uma vez é uma corrida; esperar pelo valor é determinístico.
 */
async function expectNazareScore(page: Page, expected: string) {
  const score = page.locator(
    '.leaflet-marker-icon.spot-marker[aria-label="Nazaré"] [data-spot-score]',
  );
  await expect(score).toHaveAttribute('data-spot-score', expected, { timeout: 15_000 });
}

test.describe('Explorar /mapa — garantias consolidadas (sheet mobile + painel desktop)', { tag: '@core' }, () => {
  test.describe.configure({ timeout: 60_000 });

  // ────────────────────────────────────────────────────────────────────────
  // 1. Painel desktop
  // ────────────────────────────────────────────────────────────────────────
  test.describe('painel desktop', { tag: '@core' }, () => {
    test.use({
      viewport: { width: 1440, height: 900 },
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });

    test.beforeEach(async ({ page }) => {
      await openMapa(page);
    });

    test('nasce aberto com a lista, colapsa para o rail e volta', async ({ page }) => {
      const panel = page.locator('[data-map-panel="open"]');
      await expect(panel).toBeVisible();
      await expect(panel.getByRole('listbox')).toBeVisible();

      await panel.getByRole('button', { name: /Recolher painel|Collapse panel/i }).click();
      const rail = page.locator('[data-map-panel="rail"]');
      await expect(rail).toBeVisible();
      await expect(panel).toHaveCount(0);

      await rail.getByRole('button', { name: /Abrir lista|Open spots list/i }).click();
      await expect(panel).toBeVisible();
    });

    test('«Só a bombar» existe uma única vez — no painel, não na toolbar', async ({ page }) => {
      const toggles = page.locator('[data-map-only-on-toggle]');
      await expect(toggles).toHaveCount(1);
      await expect(page.locator('[data-map-controls] [data-map-only-on-toggle]')).toHaveCount(0);
      await expect(
        page.locator('[data-map-panel] [data-map-only-on-toggle]'),
      ).toBeVisible();
    });

    test('uma só legenda de score no fullscreen desktop', async ({ page }) => {
      await expect(page.getByRole('region', { name: /Legenda do mapa|Map legend/i })).toHaveCount(1);
    });

    test('o painel não colide com a legenda (cantos opostos)', async ({ page }) => {
      // O painel e a legenda vivem no chunk lazy do mapa: `waitHydrated`
      // devolve antes de eles montarem (medido: 4/10 corridas sem NENHUM dos
      // dois no DOM, com a medição a devolver null). É o mesmo mount assíncrono
      // que os helpers de zonas já esperam — sem esta espera o teste é uma
      // corrida e falha em qualquer build com o bundle ligeiramente diferente.
      await expect(page.locator('[data-map-panel="open"]')).toBeVisible();
      await expect(page.locator('[aria-label="Legenda do mapa"]').first()).toBeAttached();

      const geo = await page.evaluate(() => {
        const panel = document.querySelector('[data-map-panel="open"]')?.getBoundingClientRect();
        const legend = document
          .querySelector('[aria-label="Legenda do mapa"]')
          ?.getBoundingClientRect();
        if (!panel || !legend) return null;
        return {
          disjoint:
            panel.right <= legend.left ||
            legend.right <= panel.left ||
            panel.bottom <= legend.top ||
            legend.bottom <= panel.top,
        };
      });
      expect(geo?.disjoint).toBe(true);
    });
  });

  // ────────────────────────────────────────────────────────────────────────
  // 2. Alvos de toque (WCAG 2.5.8)
  // ────────────────────────────────────────────────────────────────────────
  test.describe('alvos de toque', { tag: '@core' }, () => {
    test.describe('mobile 390px', { tag: '@core' }, () => {
      test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });

      test('toggles do sheet (camadas e «Ver também») ≥44px', async ({ page }) => {
        await openMapa(page, { layers: true });
        await expandMapHudFilters(page); // sheet → half

        const layers = page.getByRole('group', { name: /Camadas|Layers/i }).getByRole('button');
        for (const btn of await layers.all()) {
          await expectMinTargetSize(btn, 'toggle de camada do sheet');
        }
        const extras = page.getByRole('group', { name: /Ver também|See also/i }).getByRole('button');
        for (const btn of await extras.all()) {
          await expectMinTargetSize(btn, 'toggle «Ver também» do sheet');
        }
      });

      test('pills de modalidade ≥44px no estado half', async ({ page }) => {
        await openMapa(page);
        await expandMapHudFilters(page);

        const chips = page.getByRole('group', { name: 'Modalidade' }).getByRole('button');
        await expect(chips.first()).toBeVisible({ timeout: 10_000 });
        for (const chip of await chips.all()) {
          await expectMinTargetSize(chip, 'pill de modalidade');
        }
      });
    });

    test.describe('tablet 768px (touch — layout sm+)', { tag: '@core' }, () => {
      test.use({
        viewport: { width: 768, height: 1024 },
        hasTouch: true,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });

      test('pills do painel ≥44px', async ({ page }) => {
        await openMapa(page);
        const chips = page
          .locator('[data-map-panel]')
          .getByRole('group', { name: 'Modalidade' })
          .getByRole('button');
        await expect(chips.first()).toBeVisible({ timeout: 10_000 });
        for (const chip of await chips.all()) {
          await expectMinTargetSize(chip, 'pill de modalidade (tablet)');
        }
      });
    });

    test.describe('desktop — densidade por modalidade de input (V3′)', { tag: '@core' }, () => {
      test.use({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', reducedMotion: 'reduce' });

      test('rato puro (any-pointer: fine): pills mantêm a densidade de 36px', async ({ page }) => {
        await openMapa(page);
        // O segmented da M3 nomeia o grupo por aria-labelledby — getByRole
        // resolve o nome; o selector de atributo [aria-label] falharia.
        const surf = page.locator('[data-map-panel]').getByRole('group', { name: 'Modalidade' }).getByRole('button').nth(1); // Surf
        await expect(surf).toBeVisible();

        const box = await surf.boundingBox();
        expect(box, 'chip de modalidade deveria ter caixa mensurável').not.toBeNull();
        // Densidade preservada no desktop de rato (decisão V3′ 2026-09): 36px; a pele v6
        // (por defeito desde a B9) usa os 38 px da maquete aprovada.
        expect(box!.height, 'altura visual (rato)').toBeGreaterThanOrEqual(34);
        expect(box!.height, 'altura visual (rato)').toBeLessThanOrEqual(38);
      });

      test('toque em desktop (any-pointer: coarse): pills sobem ao piso de 44px', async ({ browser }) => {
        // Touch laptop / tablet em paisagem a renderizar o layout lg+: o
        // breakpoint de rato não se aplica — 44px garantidos (piso do projecto).
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
        const page = await ctx.newPage();
        await openMapa(page);

        const surf = page.locator('[data-map-panel]').getByRole('group', { name: 'Modalidade' }).getByRole('button').nth(1); // Surf
        await expect(surf).toBeVisible();
        const box = await surf.boundingBox();
        expect(box, 'chip de modalidade deveria ter caixa mensurável').not.toBeNull();
        expect(box!.height, 'altura (toque em desktop)').toBeGreaterThanOrEqual(44);
        await ctx.close();
      });
    });
  });

  // ────────────────────────────────────────────────────────────────────────
  // 3. Overflow / scroll / hit-test
  // ────────────────────────────────────────────────────────────────────────
  test.describe('overflow, scroll e hit-test', { tag: '@core' }, () => {
    test.describe('mobile 360–390px', { tag: '@core' }, () => {
      test.use({
        viewport: { width: 360, height: 800 },
        hasTouch: true,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });

      test('segmented de modalidade quebra de linha sem cortar (maquete §5)', async ({ page }) => {
        await openMapa(page);
        await expandMapHudFilters(page);

        // MAP-UX-V3 §5: o segmented de modalidade usa flex-wrap — as pills
        // quebram para a linha seguinte e nunca são cortadas nem roláveis
        // (o comportamento scroll-x do HUD antigo saiu na M3).
        const geo = await page.evaluate(() => {
          const region = document.querySelector('[aria-label="Modo explorar"]');
          const card = region?.querySelector('[data-sheet-half]');
          if (!card) return null;
          const cb = card.getBoundingClientRect();
          const group = card.querySelector('[role="group"][aria-labelledby]');
          if (!group) return null;
          const pills = Array.from(group.querySelectorAll('button')).map((b) => {
            const r = b.getBoundingClientRect();
            return { right: r.right, clipped: b.scrollWidth > b.clientWidth };
          });
          return {
            cardRight: Math.round(cb.right),
            wrapped: group.scrollWidth <= group.clientWidth + 1,
            multiLine: new Set(
              Array.from(group.querySelectorAll('button')).map(
                (b) => Math.round(b.getBoundingClientRect().top),
              ),
            ).size > 1,
            pills,
          };
        });
        expect(geo).not.toBeNull();
        // 9 modalidades não cabem em 360px — tem de haver quebra de linha.
        expect(geo!.multiLine, 'segmented quebra de linha em 360px').toBe(true);
        expect(geo!.wrapped, 'o grupo não transborda horizontalmente').toBe(true);
        // E nenhuma pill sai do cartão nem corta o próprio texto.
        for (const p of geo!.pills) {
          expect(p.right).toBeLessThanOrEqual(geo!.cardRight + 1);
          expect(p.clipped, 'pill com texto cortado').toBe(false);
        }
      });

      test('slider das horas não ultrapassa o sheet (regressão min-w-0)', async ({ page }) => {
        await openMapa(page, { query: '?hours=1' });
        const slider = page.locator('[data-map-hours-scrubber] input[type="range"]');
        await expect(slider).toBeVisible({ timeout: 15_000 });

        const geo = await page.evaluate(() => {
          const card = document.querySelector('[data-sheet-half]');
          const s = document.querySelector<HTMLElement>(
            '[data-map-hours-scrubber] input[type="range"]',
          );
          if (!card || !s) return null;
          const cb = card.getBoundingClientRect();
          const sb = s.getBoundingClientRect();
          return {
            sliderRight: Math.round(sb.right),
            cardRight: Math.round(cb.right),
            inside: sb.right <= cb.right + 1 && sb.left >= cb.left - 1,
          };
        });
        expect(geo).not.toBeNull();
        expect(geo!.inside).toBe(true);
        expect(geo!.sliderRight).toBeLessThanOrEqual(geo!.cardRight + 1);
      });
    });

    test.describe('mobile 390px — toggles de camadas', { tag: '@core' }, () => {
      test.use({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });

      // As camadas vivem no menu «Camadas» da pilha direita (fonte única desktop + mobile).
      for (const t of [
        { name: 'correntes', attr: 'data-map-currents-toggle', lsKey: 'ventu.map.currents', lsValue: '1' },
        { name: 'temperatura (SST)', attr: 'data-map-sst-toggle', lsKey: 'ventu.map.sst', lsValue: '1' },
        { name: 'carta náutica', attr: 'data-map-nautical-chart-toggle', lsKey: 'ventu.map.nauticalChart', lsValue: '1' },
        { name: 'radar IPMA', attr: 'data-map-radar-toggle', lsKey: 'ventu.radar.state', lsValue: null },
      ]) {
        test(`toggle «${t.name}» é o elemento de topo no menu Camadas e persiste após recarga`, async ({ page }) => {
          await openMapa(page, { radar: true, layers: true });
          const layersBtn = page.locator('[data-map-layers-menu]').first();
          await expect(layersBtn).toBeVisible({ timeout: 15_000 });
          await layersBtn.click();

          const toggle = page.locator(`[${t.attr}]`);
          await expect(toggle).toBeEnabled({ timeout: 15_000 });
          // As linhas rolam — um utilizador rola até ao controlo; só depois é
          // que tem de ser o elemento de topo.
          await toggle.scrollIntoViewIfNeeded();
          await expectTopmostHit(page, toggle);

          await expect(toggle).toHaveAttribute('aria-pressed', 'false');
          await toggle.click();
          await expect(toggle).toHaveAttribute('aria-pressed', 'true');

          // A preferência tem de estar escrita em localStorage no momento do toggle.
          const stored = await page.evaluate((key) => localStorage.getItem(key), t.lsKey);
          if (t.lsValue === null) {
            expect(stored, `${t.lsKey} escrito`).toBeTruthy();
          } else {
            expect(stored, `${t.lsKey} = ${t.lsValue}`).toBe(t.lsValue);
          }

          // Recarga com o mesmo contexto (localStorage preservado) → estado reposto.
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
          await waitHydrated(page);
          const layersBtnAfter = page.locator('[data-map-layers-menu]').first();
          await expect(layersBtnAfter).toBeVisible({ timeout: 15_000 });
          await layersBtnAfter.click();

          const after = page.locator(`[${t.attr}]`);
          await expect(after).toBeEnabled({ timeout: 15_000 });
          await expect(after).toHaveAttribute('aria-pressed', 'true');
        });
      }
    });
  });

  // ────────────────────────────────────────────────────────────────────────
  // 4. Time track (scrub)
  // ────────────────────────────────────────────────────────────────────────
  test.describe('time track — scrub das 48h (desktop 1280px)', { tag: '@core' }, () => {
    // serviceWorkers: 'block' é OBRIGATÓRIO — o SW serve /data/* do cache e
    // contorna o page.route (causa histórica de flakes nesta suite).
    test.use({
      viewport: { width: 1280, height: 720 },
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });

    test('deep link ?hours=1 liga o trilho; passo corrente→+9h muda o score da Nazaré', async ({
      page,
    }) => {
      // Autoplay do trilho pausado — sem isto o frame avança 1 passo/segundo
      // e as leituras de header/score ficam corridas (o deep link vence o
      // frame gravado — useMapHours.ts).
      await page.addInitScript(() => {
        localStorage.setItem('ventu.map.hours', JSON.stringify({ paused: true, frame: 0 }));
      });
      await openMapa(page, { query: '?hours=1' });

      await expect(page.locator('[data-map-hours="true"]')).toBeVisible();
      const track = page.locator('[data-map-time-track-mode="hours"]');
      await expect(track).toBeVisible({ timeout: 15_000 });
      // UX v3 §3 — a pill mostra «Agora · HH:MM» ao vivo e o cabeçalho do
      // scrubber «agora»/«qui 17:00» (formato da maquete, não «17h»).
      await expect(page.locator('[data-map-time-pill]')).toContainText(hhmm(0));

      await expectNazareScore(page, '20');

      const slider = page.locator('[data-map-hours-scrubber] input[type="range"]');
      await slider.fill('3');
      await expect(track).toContainText(hhmm(3));
      await expectNazareScore(page, '88');
    });

    test('deep link ?t=18 parte no passo mais próximo (17h)', async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem('ventu.map.hours', JSON.stringify({ paused: true, frame: 0 }));
      });
      await openMapa(page, { query: '?hours=1&t=18', hoursStub: MAP_HOURS_T18_STUB });

      const track = page.locator('[data-map-time-track-mode="hours"]');
      await expect(track).toBeVisible({ timeout: 15_000 });
      // O passo escolhido tem de ser o das 17:00, onde quer que caia na grelha.
      const slider = page.locator('[data-map-hours-scrubber] input[type="range"]');
      await expect(slider).toHaveValue(String(IDX_17));
      // Entre as 17:00 e as 17:59 de Lisboa o passo das 17:00 é o índice 0 —
      // o passo corrente, que o cabeçalho rotula «Agora» (UX v3 §3), não
      // «17:00». Fora dessa hora o cabeçalho mostra a hora do passo.
      await expect(track).toContainText(IDX_17 === 0 ? 'Agora' : '17:00');
      await expectNazareScore(page, '88');
    });

    test('prefers-reduced-motion: não anima sozinho — o scrubber continua a mudar a hora', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openMapa(page, { query: '?hours=1' });

      const track = page.locator('[data-map-time-track-mode="hours"]');
      await expect(track).toBeVisible({ timeout: 15_000 });
      const slider = page.locator('[data-map-hours-scrubber] input[type="range"]');
      await slider.fill('0');
      await expect(page.locator('[data-map-time-pill]')).toContainText(hhmm(0));
      await expect(page.locator('[data-map-hours-play]')).toBeVisible();
      await expectNazareScore(page, '20');

      await slider.fill('3');
      await expect(track).toContainText(hhmm(3));
      await expectNazareScore(page, '88');
    });
  });

  test.describe('time track — mobile 390px', { tag: '@core' }, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });

    test('sheet no telemóvel: ?hours=1 abre no estado half e mudar o passo muda o mapa', async ({
      page,
    }) => {
      await page.addInitScript(() => {
        localStorage.setItem('ventu.map.hours', JSON.stringify({ paused: true, frame: 0 }));
      });
      await openMapa(page, { query: '?hours=1' });

      // O deep link abre o sheet no estado «half» — onde vive o trilho.
      await expect(page.locator('[data-explore-sheet]')).toHaveAttribute(
        'data-explore-sheet',
        'half',
        { timeout: 15_000 },
      );
      await expect(page.locator('[data-map-hours-toggle]')).toBeVisible({ timeout: 15_000 });
      const track = page.locator('[data-map-time-track-mode="hours"]');
      await expect(track).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-map-time-pill]')).toContainText(hhmm(0));

      const slider = page.locator('[data-map-hours-scrubber] input[type="range"]');
      await slider.fill('3');
      await expect(track).toContainText(hhmm(3));
    });
  });

  // ────────────────────────────────────────────────────────────────────────
  // 5. Chip de estado da camada de boias
  // ────────────────────────────────────────────────────────────────────────
  test.describe('chip de estado da camada de boias', { tag: '@core' }, () => {
    // O chip vive no painel (desktop) e no peek/half do sheet (mobile); sem
    // key IH a camada nasce em aviso.
    test.use({
      viewport: { width: 1280, height: 720 },
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });

    test('alvo ≥44px, aria-expanded sincronizado e popover contido', async ({ page }) => {
      await openMapa(page, { buoy: 'noKey' });

      const chip = page.locator('[data-buoy-layer-chip="true"]');
      await expect(chip).toBeVisible({ timeout: 20_000 });
      const box = await chip.boundingBox();
      expect(box, 'chip deveria ter caixa mensurável').not.toBeNull();
      expect(box!.width, 'largura do chip').toBeGreaterThanOrEqual(44);
      expect(box!.height, 'altura do chip').toBeGreaterThanOrEqual(44);
      await expect(chip).toHaveAttribute('aria-expanded', 'false');

      await chip.click();
      const pop = page.locator('[data-buoy-chip-popover="true"]');
      await expect(pop).toBeVisible({ timeout: 5_000 });
      await expect(chip).toHaveAttribute('aria-expanded', 'true');

      // Contido no viewport (o popover é left-0 no chip — guard min(320px, 100vw-2rem)).
      const geo = await page.evaluate(() => {
        const r = document
          .querySelector('[data-buoy-chip-popover="true"]')!
          .getBoundingClientRect();
        return { left: r.left, right: r.right, vw: innerWidth };
      });
      expect(geo.left).toBeGreaterThanOrEqual(0);
      expect(geo.right).toBeLessThanOrEqual(geo.vw);

      // Escape fecha.
      await page.keyboard.press('Escape');
      await expect(pop).toHaveCount(0);
    });

    test('clique fora fecha e «Ver no mapa» (stale) activa a camada de boias', async ({ page }) => {
      await openMapa(page, { buoy: 'stale' });

      const chip = page.locator('[data-buoy-layer-chip="true"]');
      await expect(chip).toBeVisible({ timeout: 20_000 });
      await chip.click();
      const pop = page.locator('[data-buoy-chip-popover="true"]');
      await expect(pop).toBeVisible({ timeout: 5_000 });

      // Clique fora (no mapa, longe do popover) fecha.
      await page.mouse.click(700, 300);
      await expect(pop).toHaveCount(0);

      // Estado stale: abrir de novo e usar «Ver no mapa» → camada ligada +
      // preferência persistida.
      await chip.click();
      await expect(pop).toBeVisible({ timeout: 5_000 });
      await pop.getByRole('button', { name: 'Ver no mapa' }).click();
      await expect(pop).toHaveCount(0);
      expect(
        await page.evaluate(() => localStorage.getItem('ventu.map.buoys')),
      ).toBe('1');
    });
  });
});
