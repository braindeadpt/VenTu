import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { CLUSTER_TOGGLE_NAME } from './helpers/map-sheet';
import { preseedWindRingLegend } from './helpers/map-setup';
import { interceptConditions, interceptMapHours } from './helpers/conditions';
import { waitHydrated } from './helpers/hydration';
import { expandMapHudFilters } from './helpers/map-hud';

/** Nome ACESSÍVEL do «Só a bombar» — o MODO, constante (não a acção). O
 *  estado lê-se do switch (`aria-checked`) / do shell `data-map-only-on` —
 *  os filtros são `role=switch` (MapFilterSwitch), não botões com
 *  `aria-pressed`. */
const ONLY_ON_TOGGLE_NAME = 'Só a bombar';

/**
 * Sheet explorar (mobile) + painel (desktop) — a lista sincronizada do /mapa.
 *
 * Provas exigidas pela implementação aprovada (variante A):
 *  1. MESMA FONTE DE SCORE — a linha da lista, o peek «Melhor agora» e o
 *     marcador mostram o mesmo número (getBestScore com a hora activa).
 *  2. «Melhor agora» = a linha do topo = o marcador de maior score na vista.
 *  3. Deep link ?spot= abre a pré-visualização do spot (UX v3: cartão no
 *     desktop, sheet no mobile — a linha focada continua a existir no
 *     painel desktop via focusSpotId).
 *  4. Atribuição (OSM/CARTO/Open-Meteo) sempre visível — dentro do sheet em
 *     TODOS os estados e no rodapé do painel desktop.
 *  5. A lista segue o viewport — um pan/zoom reordena/reduz as linhas.
 *  6. Teclado: ↑/↓ navegam entre linhas (roving tabindex).
 */

const SPORTS = ['surf', 'kitesurf', 'windsurf', 'wakeboard', 'bodyboard', 'sup', 'foil'] as const;
const TIMES = Array.from({ length: 16 }, (_, i) => {
  const h = 8 + i * 3;
  const day = 3 + Math.floor(h / 24);
  return `2026-09-${String(day).padStart(2, '0')}T${String(h % 24).padStart(2, '0')}:00`;
});
const MAP_HOURS_STUB = {
  generatedAt: '2026-09-03T07:00:00.000Z',
  stepHours: 3,
  times: TIMES,
  sports: SPORTS,
  spots: {
    nazare: Object.fromEntries([
      ['best', TIMES.map((_, i) => (i === 3 ? 88 : 20))],
      ...SPORTS.map((s) => [s, TIMES.map((_, i) => (i === 3 ? 88 : 20))]),
    ]),
  },
};

async function openMapa(
  page: Page,
  query = '',
  debug = true,
  opts: { daytimeFixture?: boolean } = {},
): Promise<void> {
  if (opts.daytimeFixture) {
    // Hermético independentemente da hora do CI: de noite o build real põe os
    // marcadores em modo «noite» (lua sem número) e os testes de score numérico
    // em modo «Agora» falhariam.
    await interceptConditions(page, { base: 'fixture' });
  }
  await preseedWindRingLegend(page);
  await page.addInitScript((dbg) => {
    localStorage.setItem('ventu.map.cluster', '0');
    if (dbg) localStorage.setItem('ventu.mapdebug', '1');
  }, debug);
  await page.goto(`/pt/mapa/${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
  await waitHydrated(page);
  if (opts.daytimeFixture) {
    await expect(page.locator('html[data-grid-live-deferred="done"]')).toBeAttached({
      timeout: 20_000,
    });
    await expect(
      page.locator('.leaflet-marker-icon.spot-marker [data-spot-score]').first(),
    ).toBeAttached({ timeout: 20_000 });
  }
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
}

/**
 * Geometria real do ecrã: fração do mapa tapada pela moldura (sheet/painel)
 * e marcadores (spots ou clusters) cujo centro nasce debaixo dela. O teste
 * dos três estados só olhava para o atributo `data-explore-sheet` — um peek
 * do tamanho do sheet inteiro passava verde.
 */
async function chromeCoverage(page: Page, chromeSelector: string, edge: 'bottom' | 'left') {
  return page.evaluate(
    ({ sel, edge }) => {
      const c = document.querySelector('.leaflet-container')!.getBoundingClientRect();
      const ch = document.querySelector(sel)!.getBoundingClientRect();
      const covered = edge === 'bottom'
        ? (c.bottom - Math.max(ch.top, c.top)) / c.height
        : (Math.min(ch.right, c.right) - c.left) / c.width;
      const under = [...document.querySelectorAll('.leaflet-marker-pane .leaflet-marker-icon')]
        .map((m) => {
          const r = m.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, name: m.getAttribute('aria-label') ?? '' };
        })
        .filter((p) => p.x >= c.left && p.x <= c.right && p.y >= c.top && p.y <= c.bottom)
        .filter((p) => (edge === 'bottom' ? p.y > ch.top : p.x < ch.right))
        .map((p) => p.name);
      return { covered, under };
    },
    { sel: chromeSelector, edge },
  );
}

/** Score de uma linha da lista (chip mono à esquerda). */
async function rowScore(row: ReturnType<Page['locator']>): Promise<number> {
  // M7-F: as linhas têm content-visibility:auto — fora do scrollport o
  // browser salta o render da subtree e innerText pode devolver '' mesmo
  // após scrollIntoView (a a11y tree mantém sempre o texto). textContent
  // lê o DOM directamente — a visibilidade da linha já é assertada à parte.
  const txt = await row.locator('span').first().textContent();
  return Number((txt ?? '').trim());
}

/**
 * Mobile arranca sempre com cluster (readClusterPref ignora o localStorage
 * em <md) — para ler marcadores individuais há que desligar o agrupamento
 * pelo toggle real: o switch «Agrupar spots» do peek. O nome do controlo é
 * o MODO («Agrupar spots», constante) e o estado lê-se do aria-checked — não
 * do texto (auditoria 2026-09-21). Termina em half, como a versão anterior
 * (os chamadores sobem a open a partir daí).
 */
async function unclusterMarkers(page: Page): Promise<void> {
  const sheet = page.locator('[data-explore-sheet]');
  // Os chamadores podem estar em half/open — volta ao peek (o toque no
  // grabber percorre os estados) e desliga pelo switch gémeo do peek.
  for (let i = 0; i < 3; i += 1) {
    if ((await sheet.getAttribute('data-explore-sheet')) === 'peek') break;
    await page.locator('[data-sheet-grabber]').click();
  }
  await expect(sheet).toHaveAttribute('data-explore-sheet', 'peek', { timeout: 10_000 });
  const sw = page.locator('[data-sheet-peek] [data-map-cluster-toggle]').first();
  await expect(sw).toBeVisible({ timeout: 20_000 });
  if ((await sw.getAttribute('aria-checked')) === 'true') await sw.click();
  await expect(page.locator('[data-map-cluster]').first()).toHaveAttribute('data-map-cluster', 'false');
  // Contrato com os chamadores: termina em half (botão dedicado do peek).
  await page.getByRole('button', { name: /Mostrar filtros|Show filters/i }).click();
  await expect(sheet).toHaveAttribute('data-explore-sheet', 'half', { timeout: 10_000 });
  // A inserção chunked (8/batch) demora — espera marcadores individuais.
  await expect
    .poll(async () => page.locator('.leaflet-marker-icon.spot-marker').count(), { timeout: 20_000 })
    .toBeGreaterThan(10);
}

test.describe('Lista sincronizada do /mapa — sheet mobile', { tag: '@core' }, () => {
  test.describe.configure({ timeout: 90_000 });
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });

  test('três estados por toque no grabber: peek → half → open → peek', async ({ page }) => {
    await openMapa(page);
    const sheet = page.locator('[data-explore-sheet]');
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'peek');

    const grabber = page.locator('[data-sheet-grabber]');
    await grabber.click();
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'half');
    await grabber.click();
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'open');
    await grabber.click();
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'peek');
  });

  test('peek deixa o mapa à vista e nenhum spot nasce debaixo do sheet', async ({ page }) => {
    await openMapa(page);
    await expect(page.locator('[data-explore-sheet]')).toHaveAttribute('data-explore-sheet', 'peek');
    // O peek mede-se por ResizeObserver: espera o snap assentar.
    await expect
      .poll(async () => (await chromeCoverage(page, '[data-explore-sheet]', 'bottom')).covered, { timeout: 10_000 })
      .toBeLessThan(0.4);
    const { under } = await chromeCoverage(page, '[data-explore-sheet]', 'bottom');
    expect(under, 'marcadores tapados pelo peek').toEqual([]);
  });

  test('«Melhor agora» = topo da lista = marcador de maior score na vista', async ({ page }) => {
    await openMapa(page, '', true, { daytimeFixture: true });
    await unclusterMarkers(page);
    const sheet = page.locator('[data-explore-sheet]');
    // Voltar a peek para ler o «Melhor agora».
    await page.locator('[data-sheet-grabber]').click();
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'open');
    await page.locator('[data-sheet-grabber]').click();
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'peek');

    const best = page.locator('[data-sheet-best]');
    await expect(best).toBeVisible({ timeout: 20_000 });
    const bestScore = Number((await best.locator('span').first().innerText()).trim());
    const bestName = await best.locator('.font-display').innerText();

    // A inserção de marcadores é chunked (8/batch com yield) — espera que a
    // contagem stabilize (2 leituras iguais a250 ms de distância, acima de
    // qualquer pausa entre batches) antes de medir o máximo. Sem isto a
    // leitura apanha a meio e falha por timing (o topo ainda não existe),
    // não por divergência de fonte — verificado: ao assentar, o marcador da
    // Mareta (=64) está presente e bate certo com a row.
    let prevMarkerCount = -1;
    await expect
      .poll(
        async () => {
          const cur = await page
            .locator('.leaflet-marker-icon.spot-marker [data-spot-score]')
            .count();
          const stable = cur > 0 && cur === prevMarkerCount;
          prevMarkerCount = cur;
          return stable;
        },
        { timeout: 20_000, intervals: [250] },
      )
      .toBe(true);

    // O melhor score visível nos marcadores tem de bater certo.
    const maxMarker = await page.evaluate(() => {
      const scores = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.leaflet-marker-icon.spot-marker [data-spot-score]',
        ),
      ).map((el) => Math.round(Number(el.getAttribute('data-spot-score')) / 10)); // nota /10 (#210)
      return scores.length ? Math.max(...scores) : -1;
    });
    expect(bestScore).toBe(maxMarker);

    // E é a 1ª linha da lista no estado aberto, com o mesmo score e nome.
    await page.locator('[data-sheet-grabber]').click(); // half
    await page.locator('[data-sheet-grabber]').click(); // open
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'open');
    const firstRow = page.getByRole('option').first();
    // A pele v6 (por defeito desde a B9) mostra o «Melhor agora» em maiúsculas (CSS).
    await expect(firstRow).toContainText(bestName, { ignoreCase: true });
    expect(await rowScore(firstRow)).toBe(bestScore);
  });

  test('linha e marcador partilham o score — inclusive na hora activa (48h)', async ({ page }) => {
    await interceptMapHours(page, MAP_HOURS_STUB);
    await openMapa(page, '?hours=1');
    // Sheet abre em «half» com ?hours=1 — desagrupa para ler o marcador.
    await unclusterMarkers(page);

    const markerScore = page.locator(
      '.leaflet-marker-icon.spot-marker[aria-label="Nazaré"] [data-spot-score]',
    );
    await expect(markerScore).toHaveAttribute('data-spot-score', '20', { timeout: 15_000 });

    // Sheet aberto → a linha da Nazaré mostra o MESMO 20 do marcador.
    const sheet = page.locator('[data-explore-sheet]');
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'half', { timeout: 15_000 });
    await page.locator('[data-sheet-grabber]').click(); // → open
    const row = page.locator('[role="option"][data-spot-id="nazare"]');
    await expect(row).toBeVisible({ timeout: 15_000 });
    expect(await rowScore(row)).toBe(2); // 20 → nota 2

    // Scrub para as 17h (índice 3) → marcador e linha sobem juntos para 88.
    // Ciclo do grabber: open → peek; o helper leva peek → half (scrubber).
    await page.locator('[data-sheet-grabber]').click(); // open → peek
    await expandMapHudFilters(page); // peek → half
    await page.locator('[data-map-hours-scrubber] input[type="range"]').fill('3');
    await expect(markerScore).toHaveAttribute('data-spot-score', '88', { timeout: 15_000 });
    await page.locator('[data-sheet-grabber]').click(); // half → open
    await expect(row).toBeVisible({ timeout: 15_000 });
    expect(await rowScore(row)).toBe(9); // 88 → nota 9
  });

  test('deep link ?spot= abre a pré-visualização do spot (v3)', async ({ page }) => {
    // UX v3 (M4): o deep link abre o sheet do spot — a lista com a linha
    // focada era o comportamento da variante anterior (popup Leaflet).
    await openMapa(page, '?spot=nazare');
    const sheet = page.locator('[data-testid="map-spot-sheet"]');
    await expect(sheet).toBeVisible({ timeout: 20_000 });
    await expect(sheet).toContainText('Nazaré');
  });

  test('a lista segue o viewport — zoom sobre o oeste reduz as linhas', async ({ page }) => {
    await openMapa(page);
    await page.locator('[data-sheet-grabber]').click(); // half
    await page.locator('[data-sheet-grabber]').click(); // open
    const rows = page.getByRole('option');
    const before = await rows.count();
    expect(before).toBeGreaterThan(0);

    // Zoom sobre a Nazaré/Península — a lista tem de encolher para os
    // spots que ficam dentro dos novos bounds.
    const narrowed = await page.evaluate(async () => {
      const map = (window as any).__VENTU_MAP__;
      if (!map) return null;
      // moveend dispara SINCRONAMENTE dentro de setView — o listener tem de
      // existir antes da chamada, senão espera um segundo moveend que nunca vem.
      const moved = new Promise((r) => map.once('moveend', r));
      map.setView([39.6, -9.07], 11);
      await moved;
      await new Promise((r) => setTimeout(r, 400));
      return document.querySelectorAll('[role="option"]').length;
    });
    expect(narrowed).not.toBeNull();
    expect(narrowed!).toBeLessThan(before);
    expect(narrowed!).toBeGreaterThan(0);
  });

  test('atribuição visível nos três estados do sheet', async ({ page }) => {
    await openMapa(page);
    const sheet = page.locator('[data-explore-sheet]');
    // .first() — durante o cross-fade de ~240ms (reduced-motion) o estado
    // anterior renderiza por cima e o locator resolve 2 nós.
    const attr = sheet.locator('[data-sheet-attribution]').first();
    await expect(attr).toBeVisible({ timeout: 20_000 });
    await expect(attr).toContainText(/OpenStreetMap|CARTO|Open-Meteo/);

    const grabber = page.locator('[data-sheet-grabber]');
    await grabber.click(); // half
    await expect(attr).toBeVisible();
    await grabber.click(); // open
    await expect(attr).toBeVisible();
  });

  test('peek: atribuição em faixa própria — inteira, uma vez, sem sobrepor o grabber', async ({
    page,
  }) => {
    // M7-A (achado grave do auditor): a micro-linha truncada dentro do
    // grabber («max-w-[46%] truncate») cortava o texto Open-Meteo e
    // sobrepuha-se à alça. A maquete pede uma faixa própria.
    await openMapa(page);
    const sheet = page.locator('[data-explore-sheet]');
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'peek', { timeout: 20_000 });

    const attr = sheet.locator('[data-sheet-attribution]');
    await expect(attr).toHaveCount(1);
    await expect(attr).toBeVisible({ timeout: 20_000 });
    await expect(attr).toContainText('Open-Meteo');

    const geo = await page.evaluate(() => {
      const strip = document.querySelector<HTMLElement>('[data-sheet-attribution]')!;
      const grabber = document.querySelector<HTMLElement>('[data-sheet-grabber]')!;
      const a = strip.getBoundingClientRect();
      const g = grabber.getBoundingClientRect();
      const intersects =
        !(a.right <= g.left || g.right <= a.left || a.bottom <= g.top || g.bottom <= a.top);
      // Folhas-filho (links) também não podem transbordar.
      const leafOverflow = Array.from(strip.querySelectorAll<HTMLElement>('*'))
        .filter((el) => el.children.length === 0)
        .some((el) => el.scrollWidth > el.clientWidth + 1);
      return {
        intersects,
        stripOverflow: strip.scrollWidth > strip.clientWidth + 1,
        leafOverflow,
        ellipsis: getComputedStyle(strip).textOverflow === 'ellipsis',
      };
    });
    expect(geo.intersects, 'a faixa de atribuição sobrepõe o grabber').toBe(false);
    expect(geo.stripOverflow, 'atribuição cortada (scrollWidth > clientWidth)').toBe(false);
    expect(geo.leafOverflow, 'link da atribuição cortado').toBe(false);
    expect(geo.ellipsis, 'atribuição com text-overflow: ellipsis').toBe(false);

    // Uma só superfície visível no mobile: o controlo Leaflet está
    // escondido ≤767 px (globals.css §1) e o espelho do painel não existe.
    const visibleSurfaces = await page.evaluate(() => {
      const visible = (el: Element | null) =>
        !!el && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
      return [
        visible(document.querySelector('.leaflet-control-attribution')),
        visible(document.querySelector('[data-sheet-attribution]')),
        visible(document.querySelector('[data-panel-attribution]')),
      ].filter(Boolean).length;
    });
    expect(visibleSurfaces, 'atribuição tem de aparecer uma única vez').toBe(1);
  });

  test('teclado: ↑/↓ navegam entre linhas da lista', async ({ page }) => {
    await openMapa(page);
    const sheet = page.locator('[data-explore-sheet]');
    await page.locator('[data-sheet-grabber]').click(); // peek → half
    await page.locator('[data-sheet-grabber]').click(); // half → open
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'open', { timeout: 20_000 });
    const rows = page.getByRole('option');
    expect(await rows.count()).toBeGreaterThan(1);
    // O clique abriria a pré-visualização do spot (v3) — a cobertura de
    // teclado foca a primeira linha directamente e navega com as setas.
    await rows.first().focus();
    await page.keyboard.press('ArrowDown');
    const moved = page.locator('[data-explore-sheet] [role="option"]:focus');
    await expect(moved).toHaveAttribute('data-row-index', '1');
    await page.keyboard.press('ArrowUp');
    await expect(moved).toHaveAttribute('data-row-index', '0');
  });

  test('peek: «Só a bombar» mantém o nome e muda só o switch', async ({ page }) => {
    await openMapa(page);
    const sheet = page.locator('[data-explore-sheet]');
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'peek');
    const shell = page.locator('[data-map-only-on]').first();

    // O switch vive nos filtros essenciais do peek. Arranca desligado.
    // .first() — o cross-fade de 220ms desenha duas cópias (a fantasma tem
    // aria-hidden/inert) e a cópia viva vem primeiro no DOM.
    const toggle = page.locator('[data-sheet-peek] [data-map-only-on-toggle]').first();
    await expect(toggle).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('switch', { name: ONLY_ON_TOGGLE_NAME })).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(shell).toHaveAttribute('data-map-only-on', 'false');

    // Ligar: o NOME é o mesmo (o modo) — só o aria-checked e o shell mudam.
    await toggle.click();
    const on = page.locator('[data-sheet-peek] [data-map-only-on-toggle]').first();
    await expect(on).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('switch', { name: ONLY_ON_TOGGLE_NAME })).toBeVisible();
    await expect(on).toHaveAttribute('aria-checked', 'true');
    await expect(shell).toHaveAttribute('data-map-only-on', 'true');

    // Desligar: mesmo nome, aria-checked de volta a false.
    await on.click();
    await expect(
      page.locator('[data-sheet-peek] [data-map-only-on-toggle]').first(),
    ).toHaveAttribute('aria-checked', 'false');
    await expect(shell).toHaveAttribute('data-map-only-on', 'false');
  });

  test('peek: «Agrupar spots» é o switch gémeo do chip do half', async ({ page }) => {
    await openMapa(page);
    const sheet = page.locator('[data-explore-sheet]');
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'peek');
    const shell = page.locator('[data-map-cluster]').first();

    // Mobile arranca agrupado: o switch do peek arranca ligado, com o MESMO
    // nome do chip do half (o MODO, constante) — o estado lê-se do
    // aria-checked. .first() pelo mesmo motivo do teste «Só a bombar».
    const sw = page.locator('[data-sheet-peek] [data-map-cluster-toggle]').first();
    await expect(sw).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('switch', { name: CLUSTER_TOGGLE_NAME })).toBeVisible();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await expect(shell).toHaveAttribute('data-map-cluster', 'true');

    // Desligar no peek: mesmo nome, só o aria-checked e o espelho do shell
    // mudam — sem passar pelo half.
    await sw.click();
    const off = page.locator('[data-sheet-peek] [data-map-cluster-toggle]').first();
    await expect(off).toHaveAttribute('aria-checked', 'false', { timeout: 15_000 });
    await expect(page.getByRole('switch', { name: CLUSTER_TOGGLE_NAME })).toBeVisible();
    await expect(shell).toHaveAttribute('data-map-cluster', 'false', { timeout: 15_000 });

    // Uma superfície por estado: no peek não há BOTÃO com esse nome — o chip
    // só existe no half (a toolbar não monta em fullscreen).
    await expect(sheet.getByRole('button', { name: CLUSTER_TOGGLE_NAME })).toHaveCount(0);

    // Voltar a ligar no peek.
    await off.click();
    await expect(
      page.locator('[data-sheet-peek] [data-map-cluster-toggle]').first(),
    ).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });
    await expect(shell).toHaveAttribute('data-map-cluster', 'true', { timeout: 15_000 });

    // A contagem continua alcançável: no topo do half…
    await page.getByRole('button', { name: /Mostrar filtros|Show filters/i }).click();
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'half');
    await expect(page.locator('[data-sheet-half] [data-sheet-count]')).toContainText(/\d+ spots/);
  });

  test('half: o chip do cluster em «Ver também» declara o nome = modo', async ({ page }) => {
    await openMapa(page);
    const sheet = page.locator('[data-explore-sheet]');
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'peek');
    await page.locator('[data-sheet-grabber]').click();
    await expect(sheet).toHaveAttribute('data-explore-sheet', 'half');

    // O CHIP dos extras só existe no half (no peek vive o switch gémeo, no
    // open não há toggle) — escopo no [data-sheet-half] para não apanhar a
    // cópia fantasma do cross-fade.
    const half = page.locator('[data-sheet-half]');
    const chip = half.getByRole('button', { name: CLUSTER_TOGGLE_NAME });
    await expect(chip).toBeVisible({ timeout: 20_000 });

    // Nome DECLARADO (aria-label = o MODO) e não herdado do texto do chip:
    // era o único controlo do mapa sem nome próprio no DOM.
    await expect(chip).toHaveAttribute('aria-label', CLUSTER_TOGGLE_NAME);
    // Mobile arranca agrupado; o estado vive no aria-pressed, não no nome.
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-map-cluster]').first()).toHaveAttribute('data-map-cluster', 'true');

    // Desagrupar: mesmo nome, só o aria-pressed (e o espelho do shell) mudam.
    await chip.click();
    const off = half.getByRole('button', { name: CLUSTER_TOGGLE_NAME });
    await expect(off).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 });
    await expect(off).toHaveAttribute('aria-label', CLUSTER_TOGGLE_NAME);
    await expect(page.locator('[data-map-cluster]').first()).toHaveAttribute('data-map-cluster', 'false', {
      timeout: 15_000,
    });
  });
});

test.describe('Lista sincronizada do /mapa — painel desktop', { tag: '@core' }, () => {
  test.describe.configure({ timeout: 90_000 });
  test.use({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });

  test('nenhum spot nasce debaixo do painel aberto', async ({ page }) => {
    await openMapa(page);
    await expect(page.locator('[data-map-panel="open"]')).toBeVisible();
    const { under } = await chromeCoverage(page, '[data-map-panel="open"]', 'left');
    expect(under, 'marcadores tapados pelo painel').toEqual([]);
  });

  test('linhas ordenadas por score e iguais aos marcadores', async ({ page }) => {
    await openMapa(page, '', true, { daytimeFixture: true });
    const panel = page.locator('[data-map-panel="open"]');
    await expect(panel).toBeVisible({ timeout: 20_000 });
    // [role="option"] explícito — getByRole('option') também apanha os
    // <option> nativos dos selects Região/Nível (score «0» fantasma).
    const rows = panel.locator('[role="listbox"] [role="option"]');
    expect(await rows.count()).toBeGreaterThan(0);

    // Leitura em lote — um innerText por linha (~114) estourava o timeout
    // do teste em ida-e-volta CDP. E a lista ainda assenta enquanto o fit
    // inicial do mapa decorre: duas leituras iguais a 400 ms de distância
    // garantem um instantâneo estável antes da asserção de ordenação.
    const collect = () =>
      rows.evaluateAll((els) =>
        els.map((r) => Number((r.querySelector('span')?.textContent ?? '').trim())));
    let scores = await collect();
    await expect
      .poll(
        async () => {
          const cur = await collect();
          const stable =
            cur.length > 0 &&
            cur.every(Number.isFinite) &&
            JSON.stringify(cur) === JSON.stringify(scores);
          scores = cur;
          return stable;
        },
        { timeout: 20_000, intervals: [400] },
      )
      .toBe(true);
    const sorted = [...scores].sort((a, b) => b - a);
    expect(scores).toEqual(sorted);
    // O topo do painel = maior score visível nos marcadores.
    const maxMarker = await page.evaluate(() => {
      const scores = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.leaflet-marker-icon.spot-marker [data-spot-score]',
        ),
      ).map((el) => Math.round(Number(el.getAttribute('data-spot-score')) / 10)); // nota /10 (#210)
      return scores.length ? Math.max(...scores) : -1;
    });
    expect(scores[0]).toBe(maxMarker);
  });

  test('clique numa linha abre a pré-visualização do spot (cartão v3)', async ({ page }) => {
    await openMapa(page);
    const row = page.locator('[data-map-panel] [data-spot-id]').first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.click();
    await expect(page.locator('[data-testid="map-spot-card"]')).toBeVisible({ timeout: 15_000 });
  });

  test('deep link ?spot= foca a linha no painel', async ({ page }) => {
    await openMapa(page, '?spot=nazare');
    const row = page.locator('[data-map-panel] [data-spot-id="nazare"]');
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row).toBeFocused();
  });

  test('atribuição uma só vez — controlo Leaflet desviado do painel, sem espelho no rodapé', async ({ page }) => {
    await openMapa(page);
    // M6 (CORRECCOES-24SET §1): o espelho textual do painel foi removido —
    // a atribuição é só o controlo Leaflet, desviado para a direita do
    // painel aberto via --map-panel-offset. O teste antigo pedia o
    // «data-panel-attribution» visível — contrato substituído.
    await expect(page.locator('[data-panel-attribution]')).toHaveCount(0);
    const attr = page.locator('.leaflet-control-attribution');
    await expect(attr).toHaveCount(1);
    await expect(attr).toBeVisible({ timeout: 20_000 });
    await expect(attr).toContainText(/OpenStreetMap|CARTO|Open-Meteo/);
    // O painel aberto e o controlo podem ser re-montados durante o settle
    // do mapa — boundingBox() devolvia null na corrida. Mede-se em evaluate
    // com poll até a geometria estabilizar: attr.left > borda do painel.
    const panelEl = page.locator('[data-map-panel="open"]');
    await expect(panelEl).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const a = document.querySelector('.leaflet-control-attribution');
            const p = document.querySelector('[data-map-panel="open"]');
            if (!a || !p) return -1;
            const ab = a.getBoundingClientRect();
            const pb = p.getBoundingClientRect();
            if (ab.width === 0 || pb.width === 0) return -1;
            return ab.left - pb.right;
          }),
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
  });

  test('«Só a bombar»: nome = modo, estado só no switch', async ({ page }) => {
    await openMapa(page);
    // Em /mapa fullscreen o toggle vive SÓ no painel lateral (uma única casa).
    const toggle = page.locator('[data-map-panel] [data-map-only-on-toggle]');
    await expect(toggle).toBeVisible({ timeout: 20_000 });
    const shell = page.locator('[data-map-only-on]').first();

    // O nome é o MODO («Só a bombar»), não a acção — e arranca desligado.
    await expect(page.getByRole('switch', { name: ONLY_ON_TOGGLE_NAME })).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(shell).toHaveAttribute('data-map-only-on', 'false');

    // Ligar: o mesmo nome continua lá — só o aria-checked muda.
    await toggle.click();
    const on = page.getByRole('switch', { name: ONLY_ON_TOGGLE_NAME });
    await expect(on).toBeVisible({ timeout: 15_000 });
    await expect(on).toHaveAttribute('aria-checked', 'true');
    await expect(shell).toHaveAttribute('data-map-only-on', 'true');

    // Desligar: mesmo nome, aria-checked de volta a false.
    await on.click();
    const off = page.getByRole('switch', { name: ONLY_ON_TOGGLE_NAME });
    await expect(off).toBeVisible({ timeout: 15_000 });
    await expect(off).toHaveAttribute('aria-checked', 'false');
    await expect(shell).toHaveAttribute('data-map-only-on', 'false');
  });
});
