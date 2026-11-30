import { test, expect, type Page } from '@playwright/test';
import { abreHome, AGORA_MAQUETE, caixa, fixtureMaquete, FORECASTS_MAQUETE } from './helpers/homeV6';
import { forceLiveSpotMode } from './helpers/conditions';

/**
 * Fixture hermética derivada da maquete onde o vento é fraco (~3 kt → kite < 5, «Não dá»)
 * e o swell está limpo (1.5 m @ 13 s NW → surf >= 7, «Bom»/«Muito bom»).
 */
const FORECASTS_SO_SURF: Record<string, string> = Object.fromEntries(
  Object.entries(FORECASTS_MAQUETE).map(([id, raw]) => {
    const linhas = (JSON.parse(raw) as Array<Record<string, unknown>>).map((l) => ({
      ...l,
      windSpeed: 1.5,
      windGust: 2.0,
      waveHeight: 1.5,
      wavePeriod: 13,
      waveDirection: 300,
      precipitation: 0,
    }));
    return [id, JSON.stringify(linhas)];
  }),
);

async function fixtureSoSurf(page: Page) {
  await forceLiveSpotMode(page);
  await page.route(/\/data\/forecasts\/([a-z0-9-]+)\.json(\?.*)?$/, (route) => {
    const id = /forecasts\/([a-z0-9-]+)\.json/.exec(route.request().url())![1];
    const body = FORECASTS_SO_SURF[id];
    if (!body) return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body });
  });
  await page.clock.setFixedTime(AGORA_MAQUETE);
}

test.describe('Home v6 — Smart Default (Opção B) + sinal da outra modalidade', () => {
  test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });

  test('1ª visita sem preferência com kite < 5 e surf >= 5 arranca em surf SEM gravar localStorage', async ({ page }) => {
    await fixtureSoSurf(page);
    await abreHome(page, '/pt/', { maquete: true });

    await expect(page.getByTestId('home-v6')).toHaveAttribute('data-modalidade', 'surf');
    await expect(page.getByTestId('home-palavra')).toHaveText(/^(Vai\.|Dá\.)/);
    await expect(page.getByTestId('home-outra-modalidade')).toHaveCount(0);

    // Smart default não polui o localStorage com uma preferência que o utilizador não escolheu
    const guardado = await page.evaluate(() => localStorage.getItem('ventu.modalidade'));
    expect(guardado).toBeNull();

    // Tocar explicitamente em Surf no toggle confirma e grava a preferência
    await page.getByRole('group', { name: 'Modalidade', exact: true }).getByRole('button', { name: 'Surf' }).click();
    await expect(page).toHaveURL(/[?&]d=surf/);
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem('ventu.modalidade')))!)).toEqual({ d: 'surf', v: {} });
  });

  test('preferência explícita em kite (localStorage) é respeitada, mostra pill de surf e clicar muda + grava', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('ventu.modalidade', JSON.stringify({ d: 'kite', v: {} }));
    });
    await fixtureSoSurf(page);
    await abreHome(page, '/pt/', { maquete: true });

    await expect(page.getByTestId('home-v6')).toHaveAttribute('data-modalidade', 'kite');
    await expect(page.getByTestId('home-palavra')).toHaveAttribute('data-palavra', 'naoVai');

    const pill = page.getByTestId('home-outra-modalidade');
    await expect(pill).toBeVisible();
    await expect(pill).toHaveAttribute('data-modalidade', 'surf');
    await expect(pill).toContainText(/Surf .+:\s*\d+\/10\s*→/);

    // Toque >= 44px, home-lider continua acima da régua fixa e sem scroll horizontal
    const boxPill = await pill.boundingBox();
    expect(boxPill, 'pill visível').not.toBeNull();
    expect(boxPill!.height).toBeGreaterThanOrEqual(44);
    const lider = await caixa(page, '[data-testid="home-lider"]');
    expect(lider, 'home-lider').not.toBeNull();
    expect(lider!.b, 'home-lider dentro do primeiro ecrã').toBeLessThanOrEqual(844 - 100);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // Sem overflow horizontal a 360px também
    await page.setViewportSize({ width: 360, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    // Clicar no pill muda para surf, esconde o pill e grava preferência
    await pill.click();
    await expect(page.getByTestId('home-v6')).toHaveAttribute('data-modalidade', 'surf');
    await expect(page.getByTestId('home-outra-modalidade')).toHaveCount(0);
    const pref = JSON.parse((await page.evaluate(() => localStorage.getItem('ventu.modalidade')))!);
    expect(pref).toEqual({ d: 'surf', v: {} });
  });

  test('?d=kite explícito na URL respeita kite e mostra pill de surf', async ({ page }) => {
    await fixtureSoSurf(page);
    await abreHome(page, '/pt/?d=kite', { maquete: true });

    await expect(page.getByTestId('home-v6')).toHaveAttribute('data-modalidade', 'kite');
    await expect(page.getByTestId('home-outra-modalidade')).toBeVisible();
    await expect(page.getByTestId('home-outra-modalidade')).toHaveAttribute('data-modalidade', 'surf');
  });

  test('maquete normal (kite = 9) arranca em kite e não mostra pill da outra modalidade', async ({ page }) => {
    await fixtureMaquete(page);
    await abreHome(page, '/pt/', { maquete: true });

    await expect(page.getByTestId('home-v6')).toHaveAttribute('data-modalidade', 'kite');
    await expect(page.getByTestId('home-palavra')).toHaveText(/^Vai\./);
    await expect(page.getByTestId('home-outra-modalidade')).toHaveCount(0);
  });
});
