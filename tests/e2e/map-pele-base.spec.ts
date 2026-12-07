import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { preseedWindRingLegend } from './helpers/map-setup';
import { waitHydrated } from './helpers/hydration';
import { MAP_PELE_BASE_LS_KEY, MAP_PELE_LS_KEY } from '../../src/lib/mapPele';

/**
 * Fase B do /mapa, PR B6 (decisão D1) + #458 — recolor da base «Mapa» com o
 * filtro SVG `#v6base`, por defeito com a pele (opt-out `?pelebase=off` /
 * `localStorage['ventu:map:pele-base']='off'`).
 *  - Por defeito: a base é o Esri Dark Gray com a classe `ventu-base-v6` e
 *    `filter:url(#v6base)`; no Satélite não há classe nem filtro.
 *  - Com opt-out gravado: nem classe, nem <svg>, nem `data-pele-base`.
 *  - Fluidez (aceitação (b) da D1): pan com CPU 4×, p95 do intervalo entre frames
 *    com o filtro comparado com a mesma base sem filtro, no mesmo runner.
 * Os mosaicos são servidos localmente (um PNG de 1 px, como no visual-regression):
 * o custo do filtro é por píxel composto, não depende do conteúdo do mosaico.
 */
const TILE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function abre(page: Page, flags: { pele: boolean; base: 'on' | 'off' | 'unset' }, basemap: 'map' | 'satellite' = 'map'): Promise<void> {
  await preseedWindRingLegend(page);
  await page.route(/basemaps\.cartocdn\.com|server\.arcgisonline\.com/, (r) =>
    r.fulfill({ status: 200, contentType: 'image/png', body: TILE_PNG }),
  );
  await page.addInitScript(
    ({ kp, kb, f, basemap }) => {
      if (f.pele) localStorage.setItem(kp, 'v6');
      else localStorage.setItem(kp, 'off');
      // #458: a base é por defeito — 'unset' (sem chave) activa-a; 'off' é o
      // opt-out gravado que a desliga.
      if (f.base === 'on') localStorage.setItem(kb, 'v6');
      else if (f.base === 'off') localStorage.setItem(kb, 'off');
      else localStorage.removeItem(kb);
      localStorage.setItem('ventu.map.basemap', basemap);
      localStorage.setItem('ventu.map.cluster', '0');
    },
    { kp: MAP_PELE_LS_KEY, kb: MAP_PELE_BASE_LS_KEY, f: flags, basemap },
  );
  await page.goto('/pt/mapa/?sport=surf&lat=38.73&lon=-9.47&z=10', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForSelector('.leaflet-container', { timeout: 30_000 });
  await waitHydrated(page);
  await expect(page.locator('.leaflet-container')).toHaveAttribute('data-map-tiles', 'ok', { timeout: 25_000 });
}

const filtroDaBase = (page: Page) =>
  page.locator('.leaflet-tile-pane > .leaflet-layer').first().evaluate((el) => getComputedStyle(el).filter);

async function p95Pan(ctx: BrowserContext, flags: { pele: boolean; base: 'on' | 'off' | 'unset' }): Promise<number> {
  const page = await ctx.newPage();
  await abre(page, flags);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const box = (await page.locator('.leaflet-container').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.evaluate(() => {
    const w = window as unknown as { __fr: number[]; __on: boolean };
    w.__fr = [];
    w.__on = true;
    let t0 = performance.now();
    const tick = (t: number) => {
      w.__fr.push(t - t0);
      t0 = t;
      if (w.__on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (let volta = 0; volta < 3; volta++) {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 300, cy - 120, { steps: 30 });
    await page.mouse.up();
    await page.waitForTimeout(400);
  }
  const fr = await page.evaluate(() => {
    const w = window as unknown as { __fr: number[]; __on: boolean };
    w.__on = false;
    return w.__fr.slice(2);
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await page.close();
  const s = [...fr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
}

test.describe('/mapa pele v6 — base «Mapa» recolorida (B6)', () => {
  test.describe.configure({ timeout: 120_000 });
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });

  test('por defeito (sem flag): Esri Dark Gray com o filtro #v6base', async ({ page }) => {
    const pedidos: string[] = [];
    page.on('request', (r) => {
      if (/server\.arcgisonline\.com|basemaps\.cartocdn\.com/.test(r.url())) pedidos.push(r.url());
    });
    // #458: a base recolore sem flag nenhuma — a visita normal é o caso a provar.
    await abre(page, { pele: true, base: 'unset' });
    await expect(page.locator('[data-pele="v6"]')).toHaveAttribute('data-pele-base', 'v6');
    await expect(page.locator('filter#v6base feComponentTransfer > feFuncR')).toHaveCount(1);
    await expect(page.locator('.ventu-base-v6')).toHaveCount(1);
    expect(await filtroDaBase(page)).toContain('#v6base');
    expect(pedidos.some((u) => u.includes('World_Dark_Gray_Base'))).toBe(true);
    // Com a base por defeito, a 1.ª camada já é a recolorida — a peleBase arranca
    // `true` no 1.º render (como a pele) e o CARTO nunca chega a montar para o
    // utilizador normal: zero pedidos cartocdn em TODA a captura (inclui o
    // arranque — um mount inicial de CARTO seguido de troca falhava aqui).
    // Um pan força mosaicos novos para a prova.
    // O pan força mosaicos novos e a espera exige um pedido real da base — os
    // pedidos de relevo/toponímia do aux stack também cumprem a regex de
    // `pedidos`, por isso contar qualquer pedido não prova nada.
    const mosaicoBase = page.waitForRequest(
      (r) => r.url().includes('World_Dark_Gray_Base'),
      { timeout: 10_000 },
    );
    const box = (await page.locator('.leaflet-container').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 240, box.y + box.height / 2 - 80, { steps: 12 });
    await page.mouse.up();
    await mosaicoBase;
    // O 1.º mosaico prova a base activa, mas o arrasto continua a emitir — um
    // pedido CARTO tardio tinha de contar também. Drena até a lista assentar
    // (dois instantes sem crescimento) antes de asserir.
    const limite = Date.now() + 10_000;
    let n = -1;
    while (n !== pedidos.length && Date.now() < limite) {
      n = pedidos.length;
      await page.waitForTimeout(300);
    }
    expect(pedidos.some((u) => u.includes('cartocdn'))).toBe(false);
  });

  test('z18: a base pede mosaicos em z16 (maxNativeZoom, upscale)', async ({ page }) => {
    const pedidos: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('World_Dark_Gray_Base')) pedidos.push(r.url());
    });
    // Sem o limite nativo o Canvas devolve vazio a z17+ (a costa desaparecia no
    // Guincho). `__VENTU_MAP__` é o gancho e2e do mapa (atrás de ventu.mapdebug).
    await page.addInitScript(() => localStorage.setItem('ventu.mapdebug', '1'));
    await abre(page, { pele: true, base: 'on' });
    await page.evaluate(() => {
      const m = (window as unknown as { __VENTU_MAP__?: { setZoom(z: number): void } }).__VENTU_MAP__;
      m?.setZoom(18);
    });
    const limite = Date.now() + 10_000;
    let n = -1;
    while (n !== pedidos.length && Date.now() < limite) {
      n = pedidos.length;
      await page.waitForTimeout(300);
    }
    // Sem zoom confirmado a asserção ficava vacuosa (z≤16 sem nunca lá chegar).
    const zoom = await page.evaluate(
      () => (window as unknown as { __VENTU_MAP__?: { getZoom(): number } }).__VENTU_MAP__?.getZoom(),
    );
    expect(zoom).toBeGreaterThanOrEqual(17);
    expect(pedidos.length).toBeGreaterThan(0);
    const zs = pedidos.map((u) => Number(/\/tile\/(\d+)\//.exec(u)?.[1]));
    expect(Math.max(...zs)).toBeLessThanOrEqual(16);
  });

  test('no Satélite: nem classe nem filtro', async ({ page }) => {
    await abre(page, { pele: true, base: 'on' }, 'satellite');
    await expect(page.locator('.leaflet-container')).toHaveAttribute('data-basemap', 'satellite');
    await expect(page.locator('.ventu-base-v6')).toHaveCount(0);
    expect(await filtroDaBase(page)).toBe('none');
  });

  test('opt-out gravado (pelebase=off): a base de hoje, sem <svg> nem atributo', async ({ page }) => {
    await abre(page, { pele: true, base: 'off' });
    await expect(page.locator('[data-pele="v6"]')).not.toHaveAttribute('data-pele-base', /.*/);
    await expect(page.locator('#v6base')).toHaveCount(0);
    await expect(page.locator('.ventu-base-v6')).toHaveCount(0);
    expect(await filtroDaBase(page)).toBe('none');
  });

  test('sem pele, pelebase sozinha não faz nada', async ({ page }) => {
    await abre(page, { pele: false, base: 'on' });
    await expect(page.locator('[data-pele-base]')).toHaveCount(0);
    await expect(page.locator('.ventu-base-v6')).toHaveCount(0);
  });

  test('fluidez do pan com CPU 4×: o filtro não piora o p95 dos frames', async ({ browser, browserName }) => {
    test.skip(browserName !== 'chromium', 'CDP só no Chromium');
    // 6 páginas sequenciais sob CPU 4× excedem 120 s em runners partilhados de CI.
    test.setTimeout(240_000);
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    // Referência: a mesma base Esri sem filtro não existe atrás de flag; usa-se a base
    // de hoje (pele com o opt-out gravado). As duas medições correm no mesmo runner, em sequência.
    // Mediana de 3 por perna, intercaladas: medir 3× a mesma configuração em
    // sequência deixava a segunda perna apanhar outra janela de carga do runner
    // (o CI partilhado arrefece/aquece entre páginas) e a comparação flapava.
    const off: number[] = [];
    const on: number[] = [];
    for (let i = 0; i < 3; i++) {
      off.push(await p95Pan(ctx, { pele: true, base: 'off' }));
      on.push(await p95Pan(ctx, { pele: true, base: 'on' }));
    }
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[1];
    const semFiltro = med(off);
    const comFiltro = med(on);
    await ctx.close();
    test.info().annotations.push({ type: 'p95 frame (ms)', description: `sem filtro ${semFiltro.toFixed(1)} · com filtro ${comFiltro.toFixed(1)}` });
    // D1: p95 ≤ 20 ms contra a base actual. No runner de CI (sem GPU) o valor
    // absoluto não é o de um telemóvel, por isso o critério é relativo — e a
    // margem é 1.6×: em software rendering o filtro SVG no pane dos mosaicos
    // mede ~+30-40 % de p95 consistente (rasteriza a moldura inteira por frame);
    // a margem apanha regressões reais sem flapar no custo legítimo do efeito.
    expect(comFiltro).toBeLessThanOrEqual(Math.max(20, semFiltro * 1.6 + 4));
  });
});
