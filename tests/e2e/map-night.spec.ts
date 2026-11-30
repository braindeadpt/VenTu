import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { preseedWindRingLegend } from './helpers/map-setup';
import { waitHydrated } from './helpers/hydration';
import { interceptConditions, notaV6DeNoite } from './helpers/conditions';

/**
 * Estado «noite» do /mapa (#218 D3, opção 1 aprovada): numa frame das 48 h em
 * que o motor v6 não dá nota (map-hours kitesurf/surf = `null`), o marcador
 * fica sem número no fill v6 `noite` (#56677B) e a linha da lista mostra o
 * chip «noite» no lugar da nota. «Todos» (`best`, D5) continua numérico.
 *
 * Stub: o `map-hours.json` da fixture com as séries kitesurf e surf a `null`
 * em TODAS as frames — independente da hora a que o CI corre.
 */
const NIGHT_FILL_RGB = 'rgb(86, 103, 123)'; // #56677B

async function stubNightMapHours(page: Page): Promise<void> {
  await page.route('**/data/map-hours.json', async (route) => {
    const res = await route.fetch();
    const j = (await res.json()) as { spots?: Record<string, Record<string, Array<number | null>>> };
    for (const row of Object.values(j.spots ?? {})) {
      for (const k of ['kitesurf', 'surf']) if (Array.isArray(row[k])) row[k] = row[k].map(() => null);
    }
    await route.fulfill({ response: res, json: j });
  });
}

async function openMapa(page: Page, path: string): Promise<void> {
  await preseedWindRingLegend(page);
  await page.addInitScript(() => {
    // Agrupar desligado: todos os spots ficam marcadores completos.
    localStorage.setItem('ventu.map.cluster', '0');
    // Trilho pausado — o frame não avança sozinho.
    localStorage.setItem('ventu.map.hours', JSON.stringify({ paused: true, frame: 0 }));
  });
  await page.goto(path, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
  await waitHydrated(page);
  await expect(page.locator('[data-map-hours="true"]').first()).toBeAttached({ timeout: 20_000 });
}

const nazareMarker = (page: Page) =>
  page.locator('.leaflet-marker-icon.spot-marker[data-spot-id="nazare"]');

test.describe('/mapa — estado «noite» (#218 D3)', () => {
  test.describe.configure({ timeout: 90_000 });
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });

  test('surf numa frame de noite: marcador sem número no fill noite, linha com «noite»', async ({ page }) => {
    await stubNightMapHours(page);
    await openMapa(page, '/pt/mapa/?hours=1&sport=surf');

    // Marcador: data-spot-night, sem data-spot-score, fill #56677B, nome acessível.
    const marker = nazareMarker(page);
    await expect(marker.locator('[data-spot-night="true"]')).toBeAttached({ timeout: 20_000 });
    await expect(marker.locator('[data-spot-score]')).toHaveCount(0);
    await expect(marker).toHaveAttribute('aria-label', 'Nazaré · noite, sem nota');
    const disc = marker.locator('.v3in, [data-v3kind="dot"] i').first();
    expect(await disc.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(NIGHT_FILL_RGB);
    // Sem número no disco.
    expect(((await marker.textContent()) ?? '').trim()).not.toMatch(/\d/);

    // Nenhum marcador de spot com série surf mostra nota nesta frame.
    await expect
      .poll(() => page.locator('.leaflet-marker-icon.spot-marker [data-spot-night]').count(), { timeout: 20_000 })
      .toBeGreaterThan(5);

    // Lista do painel: a linha da Nazaré tem o chip «noite» (role=img, nome acessível).
    const panel = page.locator('[data-map-panel="open"]');
    await expect(panel).toBeVisible({ timeout: 20_000 });
    const row = panel.locator('[role="option"][data-spot-id="nazare"]');
    await row.scrollIntoViewIfNeeded();
    const chip = row.locator('[data-row-night="true"]');
    await expect(chip).toHaveText('noite', { timeout: 15_000 });
    await expect(chip).toHaveAttribute('aria-label', 'noite, sem nota');
    expect(await chip.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(NIGHT_FILL_RGB);

    // As linhas de noite ficam depois das que têm nota (nunca no topo com outra nota abaixo).
    const kinds = await panel
      .locator('[role="listbox"] [role="option"]')
      .evaluateAll((els) => els.map((r) => (r.querySelector('[data-row-night]') ? 'n' : 's')).join(''));
    expect(kinds).toMatch(/^s*n*$/);
  });

  test('pré-visualização do spot de noite: «noite» no lugar da nota', async ({ page }) => {
    await stubNightMapHours(page);
    await openMapa(page, '/pt/mapa/?hours=1&sport=surf');
    const marker = nazareMarker(page);
    await expect(marker.locator('[data-spot-night="true"]')).toBeAttached({ timeout: 20_000 });
    await marker.click();
    const card = page.locator('[data-card-night="true"]');
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card).toHaveText('noite');
    await expect(card).toHaveAttribute('aria-label', 'noite, sem nota');
    await expect(page.locator('[data-card-score]')).toHaveCount(0);
  });

  test('EN, kitesurf: «night» / «night, no score»', async ({ page }) => {
    await stubNightMapHours(page);
    await openMapa(page, '/en/mapa/?hours=1&sport=kitesurf');
    const marker = page.locator('.leaflet-marker-icon.spot-marker[data-spot-id="guincho"]');
    await expect(marker.locator('[data-spot-night="true"]')).toBeAttached({ timeout: 20_000 });
    await expect(marker).toHaveAttribute('aria-label', /· night, no score$/);
    const row = page.locator('[data-map-panel="open"] [role="option"][data-spot-id="guincho"]');
    await row.scrollIntoViewIfNeeded();
    await expect(row.locator('[data-row-night="true"]')).toHaveText('night', { timeout: 15_000 });
  });

  test('«Todos» (best, D5): continua numérico — nenhum marcador de noite', async ({ page }) => {
    // O frame 0 dos dados vivos pode ser de noite (a corrida CI é de madrugada):
    // aqui o «best» fica sempre com número, senão a assert dependia da hora.
    await page.route('**/data/map-hours.json', async (route) => {
      const res = await route.fetch();
      const j = (await res.json()) as { spots?: Record<string, Record<string, Array<number | null>>> };
      for (const row of Object.values(j.spots ?? {})) {
        for (const k of ['kitesurf', 'surf']) if (Array.isArray(row[k])) row[k] = row[k].map(() => null);
        if (Array.isArray(row.best)) row.best = row.best.map((v) => v ?? 50);
      }
      await route.fulfill({ response: res, json: j });
    });
    await openMapa(page, '/pt/mapa/?hours=1&sport=all');
    await expect(nazareMarker(page).locator('[data-spot-score]')).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('.leaflet-marker-icon.spot-marker [data-spot-night]')).toHaveCount(0);
    await expect(page.locator('[data-row-night]')).toHaveCount(0);
  });

  test('«Todos» (best, D5): best a null em todas as horas → marcador e linha em noite', async ({ page }) => {
    // O caso inverso do teste acima: quando nem o «best» tem nota, o marcador
    // e a linha mostram o estado de noite também no modo Todos.
    await page.route('**/data/map-hours.json', async (route) => {
      const res = await route.fetch();
      const j = (await res.json()) as { spots?: Record<string, Record<string, Array<number | null>>> };
      for (const row of Object.values(j.spots ?? {})) {
        if (Array.isArray(row.best)) row.best = row.best.map(() => null);
      }
      await route.fulfill({ response: res, json: j });
    });
    await openMapa(page, '/pt/mapa/?hours=1&sport=all');
    await expect(nazareMarker(page).locator('[data-spot-night="true"]')).toBeAttached({ timeout: 20_000 });
    const row = page.locator('[data-map-panel="open"] [role="option"][data-spot-id="nazare"]');
    await row.scrollIntoViewIfNeeded();
    await expect(row.locator('[data-row-night="true"]')).toBeAttached({ timeout: 15_000 });
  });

  test('modo «Agora» (sem ?hours=1) à noite: marcadores lua sem zeros, lista «noite», pill noite e botão «Próxima manhã»', async ({ page }) => {
    await interceptConditions(page, { base: 'fixture', all: notaV6DeNoite });
    await preseedWindRingLegend(page);
    await page.addInitScript(() => {
      localStorage.setItem('ventu.map.cluster', '0');
      localStorage.removeItem('ventu.map.hours.enabled');
      localStorage.removeItem('ventu.map.hours');
    });
    await page.goto('/pt/mapa/?sport=surf', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
    await waitHydrated(page);
    await expect(page.locator('html[data-grid-live-deferred="done"]')).toBeAttached({ timeout: 20_000 });

    // Continua em modo «Agora» (timeline 48 h desligada).
    await expect(page.locator('[data-map-hours="false"]').first()).toBeAttached({ timeout: 10_000 });

    // Marcador da Nazaré: lua sem número no fill #56677B e zero marcadores com nota numérica.
    const marker = nazareMarker(page);
    await expect(marker.locator('[data-spot-night="true"]')).toBeAttached({ timeout: 20_000 });
    await expect(marker.locator('[data-spot-score]')).toHaveCount(0);
    await expect(marker).toHaveAttribute('aria-label', 'Nazaré · noite, sem nota');
    const disc = marker.locator('.v3in, [data-v3kind="dot"] i').first();
    expect(await disc.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(NIGHT_FILL_RGB);
    expect(((await marker.textContent()) ?? '').trim()).not.toMatch(/\d/);
    await expect(page.locator('.leaflet-marker-icon.spot-marker [data-spot-score]')).toHaveCount(0);

    // Lista do painel: linha da Nazaré mostra chip «noite».
    const panel = page.locator('[data-map-panel="open"]');
    await expect(panel).toBeVisible({ timeout: 20_000 });
    const row = panel.locator('[role="option"][data-spot-id="nazare"]');
    await row.scrollIntoViewIfNeeded();
    await expect(row.locator('[data-row-night="true"]')).toHaveText('noite', { timeout: 15_000 });

    // Pill temporal mostra estado «Noite» + «Agora» e o atalho «Próxima manhã» está visível.
    const pill = page.locator('[data-map-time-pill]');
    await expect(pill.locator('[data-map-pill-night="true"]')).toContainText('Noite');
    await expect(pill).toContainText('Agora');
    const nextBtn = page.locator('[data-map-next-morning]');
    await expect(nextBtn).toBeVisible({ timeout: 10_000 });
    await expect(nextBtn).toHaveText('Próxima manhã');
  });

  test('clicar em «Próxima manhã» liga 48 h, salta para a frame diurna e mostra nota numérica', async ({ page }) => {
    await interceptConditions(page, { base: 'fixture', all: notaV6DeNoite });
    await page.route('**/data/map-hours.json', async (route) => {
      const res = await route.fetch();
      const j = (await res.json()) as { spots?: Record<string, Record<string, Array<number | null>>> };
      for (const row of Object.values(j.spots ?? {})) {
        for (const k of ['surf', 'kitesurf', 'best']) {
          if (Array.isArray(row[k])) {
            row[k] = row[k].map((_, i) => (i < 2 ? null : 75));
          }
        }
      }
      await route.fulfill({ response: res, json: j });
    });
    await preseedWindRingLegend(page);
    await page.addInitScript(() => {
      localStorage.setItem('ventu.map.cluster', '0');
      localStorage.removeItem('ventu.map.hours.enabled');
      localStorage.removeItem('ventu.map.hours');
    });
    await page.goto('/pt/mapa/?sport=surf', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
    await waitHydrated(page);
    await expect(page.locator('html[data-grid-live-deferred="done"]')).toBeAttached({ timeout: 20_000 });

    const marker = nazareMarker(page);
    await expect(marker.locator('[data-spot-night="true"]')).toBeAttached({ timeout: 20_000 });

    const nextBtn = page.locator('[data-map-next-morning]');
    await expect(nextBtn).toBeVisible({ timeout: 10_000 });
    await nextBtn.click();

    // Liga a timeline 48 h e salta directamente para a frame 2 (primeira diurna, score 75 → nota 8).
    await expect(page.locator('[data-map-hours="true"]').first()).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('[data-map-hours-scrubber] input[type="range"]')).toHaveValue('2', { timeout: 15_000 });
    await expect(marker.locator('[data-spot-score="75"]')).toBeAttached({ timeout: 20_000 });
    await expect(marker).toContainText('8');
    await expect(marker.locator('[data-spot-night]')).toHaveCount(0);
    // Já de dia, o atalho «Próxima manhã» desaparece.
    await expect(nextBtn).toHaveCount(0);
  });

  test('com «Só a bombar» ligado à noite em modo «Agora»: pill «Noite · Agora» e «Próxima manhã» funcionam e mostram marcadores a bombar de manhã', async ({ page }) => {
    await interceptConditions(page, { base: 'fixture', all: notaV6DeNoite });
    await page.route('**/data/map-hours.json', async (route) => {
      const res = await route.fetch();
      const j = (await res.json()) as { spots?: Record<string, Record<string, Array<number | null>>> };
      for (const row of Object.values(j.spots ?? {})) {
        for (const k of ['surf', 'kitesurf', 'best']) {
          if (Array.isArray(row[k])) {
            row[k] = row[k].map((_, i) => (i < 2 ? null : 75));
          }
        }
      }
      await route.fulfill({ response: res, json: j });
    });
    await preseedWindRingLegend(page);
    await page.addInitScript(() => {
      localStorage.setItem('ventu.map.cluster', '0');
      localStorage.setItem('ventu.map.onlyOn', '1');
      localStorage.removeItem('ventu.map.hours.enabled');
      localStorage.removeItem('ventu.map.hours');
    });
    await page.goto('/pt/mapa/?sport=surf', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
    await waitHydrated(page);
    await expect(page.locator('html[data-grid-live-deferred="done"]')).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('[data-map-only-on="true"]').first()).toBeAttached({ timeout: 10_000 });

    // Mesmo sem marcadores visíveis à noite com «Só a bombar», a pill anuncia Noite · Agora e mostra o atalho.
    const pill = page.locator('[data-map-time-pill]');
    await expect(pill.locator('[data-map-pill-night="true"]')).toContainText('Noite', { timeout: 15_000 });
    await expect(pill).toContainText('Agora');
    const nextBtn = page.locator('[data-map-next-morning]');
    await expect(nextBtn).toBeVisible({ timeout: 10_000 });
    await expect(nextBtn).toHaveText('Próxima manhã');

    await nextBtn.click();

    // Salta para a frame diurna (75 >= 70) e os marcadores a bombar reaparecem com nota 8.
    await expect(page.locator('[data-map-hours="true"]').first()).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('[data-map-hours-scrubber] input[type="range"]')).toHaveValue('2', { timeout: 15_000 });
    const marker = nazareMarker(page);
    await expect(marker.locator('[data-spot-score="75"]')).toBeAttached({ timeout: 20_000 });
    await expect(marker).toContainText('8');
    await expect(marker.locator('[data-spot-night]')).toHaveCount(0);
    await expect(nextBtn).toHaveCount(0);
  });

  test('activar «Próxima manhã» por teclado mantém o foco no scrubber e anuncia a nova frame via aria-live', async ({ page }) => {
    await interceptConditions(page, { base: 'fixture', all: notaV6DeNoite });
    await page.route('**/data/map-hours.json', async (route) => {
      const res = await route.fetch();
      const j = (await res.json()) as { spots?: Record<string, Record<string, Array<number | null>>> };
      for (const row of Object.values(j.spots ?? {})) {
        for (const k of ['surf', 'kitesurf', 'best']) {
          if (Array.isArray(row[k])) {
            row[k] = row[k].map((_, i) => (i < 2 ? null : 75));
          }
        }
      }
      await route.fulfill({ response: res, json: j });
    });
    await preseedWindRingLegend(page);
    await page.addInitScript(() => {
      localStorage.setItem('ventu.map.cluster', '0');
      localStorage.removeItem('ventu.map.hours.enabled');
      localStorage.removeItem('ventu.map.hours');
    });
    await page.goto('/pt/mapa/?sport=surf', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
    await waitHydrated(page);
    await expect(page.locator('html[data-grid-live-deferred="done"]')).toBeAttached({ timeout: 20_000 });

    const nextBtn = page.locator('[data-map-next-morning]');
    await expect(nextBtn).toBeVisible({ timeout: 15_000 });
    await nextBtn.focus();
    await page.keyboard.press('Enter');

    await expect(page.locator('[data-map-hours="true"]').first()).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('[data-map-hours-scrubber] input[type="range"]')).toHaveValue('2', { timeout: 15_000 });
    await expect(nextBtn).toHaveCount(0);

    // O foco nunca cai para BODY: vai para o input range do scrubber (ou para a pill temporal).
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const el = document.activeElement;
            if (!el || el.tagName === 'BODY') return 'BODY';
            if (el.matches('[data-map-hours-scrubber] input[type="range"]')) return 'range';
            if (el.matches('[data-map-time-pill]')) return 'pill';
            return el.tagName;
          }),
        { timeout: 10_000 },
      )
      .toMatch(/^(range|pill)$/);

    // Região aria-live anuncia a nova hora/dia.
    await expect(page.locator('[data-map-time-live]')).toHaveText(/^A mostrar \S+ \d{2}:\d{2}$/, {
      timeout: 10_000,
    });
  });

  test('diurno com «Só a bombar» (onlyOn=1): régua 48 h usa timeSpots e mantém pico futuro de spot escondido na frame actual', async ({ page }) => {
    await page.route('**/data/map-hours.json', async (route) => {
      const res = await route.fetch();
      const j = (await res.json()) as {
        times?: string[];
        spots?: Record<string, Record<string, Array<number | null>>>;
      };
      const len = j.times?.length ?? 16;
      for (const [spotId, row] of Object.entries(j.spots ?? {})) {
        if (!Array.isArray(row.surf)) continue;
        row.surf = Array.from({ length: len }, (_, i) => {
          if (i === 0) return spotId === 'guincho' ? 80 : spotId === 'nazare' ? 60 : 50;
          if (i === 2) return spotId === 'nazare' ? 90 : 50;
          return 50;
        });
      }
      await route.fulfill({ response: res, json: j });
    });
    await preseedWindRingLegend(page);
    await page.addInitScript(() => {
      localStorage.setItem('ventu.map.cluster', '0');
      localStorage.setItem('ventu.map.onlyOn', '1');
      localStorage.setItem('ventu.map.hours', JSON.stringify({ paused: true, frame: 0 }));
    });
    // Vista fixa da costa continental (lat/lon/z → skipInitialFit): mantém Guincho e Nazaré
    // dentro dos bounds geográficos mesmo quando «Só a bombar» esconde a Nazaré na frame 0.
    await page.goto('/pt/mapa/?hours=1&sport=surf&lat=39.35&lon=-8.95&z=7', {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
    await waitHydrated(page);
    await expect(page.locator('[data-map-hours="true"]').first()).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('[data-map-only-on="true"]').first()).toBeAttached({ timeout: 10_000 });

    const guincho = page.locator('.leaflet-marker-icon.spot-marker[data-spot-id="guincho"]');
    const nazare = nazareMarker(page);

    // Frame 0: Guincho (80) visível; Nazaré (60 < 65) escondida por «Só a bombar».
    await expect(guincho.locator('[data-spot-score="80"]')).toBeAttached({ timeout: 20_000 });
    await expect(guincho).toContainText('8');
    await expect(nazare).toHaveCount(0);

    // A régua 48 h reflecte o melhor da vista geográfica (`timeSpots`): 8 na frame 0 e 9 na frame 2.
    const scrubber = page.locator('[data-map-hours-scrubber]');
    await expect(scrubber).toBeVisible({ timeout: 15_000 });
    const barras = scrubber.locator('[data-mr="r-bar"]');
    await expect(barras.nth(0)).toHaveText('8', { timeout: 15_000 });
    await expect(barras.nth(0)).toHaveAttribute('data-tier', 'good');
    await expect(barras.nth(2)).toHaveText('9', { timeout: 15_000 });
    await expect(barras.nth(2)).toHaveAttribute('data-tier', 'epic');

    const range = scrubber.locator('input[type="range"]');
    await expect(range).toHaveValue('0');
    await expect(range).toHaveAttribute('aria-valuetext', /melhor score na vista 8$/);

    // Ao avançar para a frame 2, Nazaré aparece com score 90 (nota 9) e Guincho (50) sai.
    await range.fill('2');
    await expect(range).toHaveValue('2');
    await expect(range).toHaveAttribute('aria-valuetext', /melhor score na vista 9$/);
    await expect(nazare.locator('[data-spot-score="90"]')).toBeAttached({ timeout: 20_000 });
    await expect(nazare).toContainText('9');
    await expect(guincho).toHaveCount(0);
  });

  test('«Próxima manhã» por teclado quando map-hours.json só tem frames null: botão desaparece e foco regressa à pill temporal', async ({ page }) => {
    await interceptConditions(page, { base: 'fixture', all: notaV6DeNoite });
    await stubNightMapHours(page);
    await preseedWindRingLegend(page);
    await page.addInitScript(() => {
      localStorage.setItem('ventu.map.cluster', '0');
      localStorage.removeItem('ventu.map.hours.enabled');
      localStorage.removeItem('ventu.map.hours');
    });
    await page.goto('/pt/mapa/?sport=surf', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
    await waitHydrated(page);
    await expect(page.locator('html[data-grid-live-deferred="done"]')).toBeAttached({ timeout: 20_000 });

    const nextBtn = page.locator('[data-map-next-morning]');
    await expect(nextBtn).toBeVisible({ timeout: 15_000 });
    await nextBtn.focus();
    await page.keyboard.press('Enter');

    // Sem nenhuma frame diurna nas próximas 48 h, o atalho desmonta-se sem loop.
    await expect(page.locator('[data-map-hours="true"]').first()).toBeAttached({ timeout: 20_000 });
    await expect(nextBtn).toHaveCount(0, { timeout: 15_000 });

    // O foco regressa à pill temporal (nunca cai para BODY).
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const el = document.activeElement;
            if (!el || el.tagName === 'BODY') return 'BODY';
            if (el.matches('[data-map-time-pill]')) return 'pill';
            return el.tagName;
          }),
        { timeout: 10_000 },
      )
      .toBe('pill');
  });

  test('«Próxima manhã» quando map-hours.json falha com HTTP 500: sem crash, botão desaparece e mapa mantém marcadores de noite interactivos', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    let mapHoursRequests = 0;
    await interceptConditions(page, { base: 'fixture', all: notaV6DeNoite });
    await page.route('**/data/map-hours.json', (route) => {
      mapHoursRequests += 1;
      return route.fulfill({ status: 500, contentType: 'text/plain', body: 'Internal Server Error' });
    });
    await preseedWindRingLegend(page);
    await page.addInitScript(() => {
      localStorage.setItem('ventu.map.cluster', '0');
      localStorage.removeItem('ventu.map.hours.enabled');
      localStorage.removeItem('ventu.map.hours');
    });
    await page.goto('/pt/mapa/?sport=surf', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
    await waitHydrated(page);
    await expect(page.locator('html[data-grid-live-deferred="done"]')).toBeAttached({ timeout: 20_000 });

    const marker = nazareMarker(page);
    await expect(marker.locator('[data-spot-night="true"]')).toBeAttached({ timeout: 20_000 });

    const nextBtn = page.locator('[data-map-next-morning]');
    await expect(nextBtn).toBeVisible({ timeout: 15_000 });
    await nextBtn.click();

    // O pedido falhado com HTTP 500 foi servido, sem crash, o atalho desaparece e o modo 48 h não fica activo.
    await expect.poll(() => mapHoursRequests, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    await expect(nextBtn).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('[data-map-hours="false"]').first()).toBeAttached({ timeout: 10_000 });

    // Marcadores de noite mantêm-se intactos (sem zeros vermelhos) e o mapa continua interactivo.
    await expect(marker.locator('[data-spot-night="true"]')).toBeAttached({ timeout: 10_000 });
    await expect(page.locator('.leaflet-marker-icon.spot-marker [data-spot-score]')).toHaveCount(0);
    await marker.click();
    await expect(page.locator('[data-card-night="true"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-card-night="true"]')).toHaveText('noite');
    await expect(page.locator('[data-card-score]')).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  });
});

/**
 * Capturas para a revisão do PR (390 e 1440): /pt/mapa numa frame de noite
 * (lista aberta) e o «Perto daqui» da Guincho com o map-hours v6 a `null`.
 * Ficam em test-results/ (artefacto do Agent verify). O bloco do «Perto
 * daqui» só pede o map-hours quando se aproxima do ecrã — por isso a captura
 * faz scroll até ele antes de fotografar (a fullPage do agent-screenshots
 * não o carrega).
 */
for (const vp of [
  { name: '390', width: 390, height: 844, mobile: true },
  { name: '1440', width: 1440, height: 900, mobile: false },
]) {
  test.describe(`capturas noite ${vp.name}`, () => {
    test.describe.configure({ timeout: 90_000 });
    test.use({
      viewport: { width: vp.width, height: vp.height },
      hasTouch: vp.mobile,
      isMobile: vp.mobile,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });

    test(`/pt/mapa numa frame de noite (${vp.name})`, async ({ page }, testInfo) => {
      await stubNightMapHours(page);
      await openMapa(page, '/pt/mapa/?hours=1&sport=surf');
      await expect(page.locator('.leaflet-marker-icon.spot-marker [data-spot-night]').first()).toBeAttached({ timeout: 20_000 });
      if (vp.mobile) {
        // Sheet aberto: a lista com os chips «noite».
        const sheet = page.locator('[data-explore-sheet]');
        for (let i = 0; i < 3 && (await sheet.getAttribute('data-explore-sheet')) !== 'open'; i += 1) {
          await page.locator('[data-sheet-grabber]').click();
        }
      }
      await expect(page.locator('[data-row-night="true"]').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(800);
      await page.screenshot({ path: testInfo.outputPath(`mapa-noite-${vp.name}.png`) });
    });

    test(`«Perto daqui» de noite na Guincho (${vp.name})`, async ({ page }, testInfo) => {
      await stubNightMapHours(page);
      await page.goto('/pt/spots/guincho/?d=surf', { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await waitHydrated(page);
      const perto = page.locator('#perto');
      await perto.scrollIntoViewIfNeeded();
      const noite = perto.locator('[data-nearby-night]');
      await expect(noite.first()).toBeVisible({ timeout: 20_000 });
      await expect(noite.first()).toHaveText('noite');
      await page.waitForTimeout(500);
      await perto.screenshot({ path: testInfo.outputPath(`perto-noite-${vp.name}.png`) });
    });
  });
}
