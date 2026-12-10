/**
 * CI guard: listing pages must never re-serialize spot-detail data.
 *
 * Why this exists: 847350f9c baked each spot's full conditions + hourly
 * forecast into the static HTML to fix the spot-page CLS, but the bake lived
 * in the shared loadSpotData() loader. Home, /spots/, /mapa/, explorar and
 * modalidades — every listing route — then serialized all 185 forecasts
 * (31,080 rows) into their HTML + RSC payloads without consuming them:
 * ~22 MB raw per route dir (measured), 2458 KB transfer on home, Perf 52.
 * cb6fb1806 split the loader (loadSpotListings vs loadSpotData), dropping
 * listing payloads to ~2.2 MB per route dir.
 *
 * This guard is mechanism-agnostic: whatever the cause, if a route dir's
 * payloads (index.html + __next.* RSC files, raw bytes) blow past the budget,
 * the build fails. Budgets are ~2.3x today's lean size and ~4x below the
 * regression size, so organic growth (more spots, longer copy) has room, but
 * a reload of the 31k-row bake is caught instantly.
 *
 * Every locale route dir with an index.html is checked, spot pages
 * (spots/<slug>) included — they bake one spot's forecast and sit at ~0.5 MB,
 * so the same bloat would trip them too; the budget only fires on real
 * payload regressions, never on the detail rows each spot page legitimately
 * carries.
 *
 * Usage: node scripts/check-payload-budgets.js [--out-dir <dir>] [--data-dir <dir>]
 *
 * --data-dir <dir>: check the data-file budgets against that directory (e.g.
 * public/data in the update-data pipeline) instead of <out>/data. Route-dir
 * checks are skipped when out/ doesn't exist — the data pipeline never builds
 * the export, so it can only gate the blobs it just generated.
 */
const fs = require('fs');
const path = require('path');

const outDir = process.argv.includes('--out-dir')
  ? process.argv[process.argv.indexOf('--out-dir') + 1]
  : path.join(__dirname, '..', 'out');
const dataDirOverride = process.argv.includes('--data-dir')
  ? process.argv[process.argv.indexOf('--data-dir') + 1]
  : null;

// MB — see header comment for the calibration (lean ~2.2, regression ~22).
const BUDGET_MB = 5;

function dirPayloadBytes(dir) {
  let sum = 0;
  let files = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return null;
  }
  for (const name of entries) {
    // The route's own payload: the baked HTML plus the RSC/prefetch files
    // (__next.$d$locale*.txt, __next._full.txt, ...). Never descend into
    // subdirectories — spots/<slug> pages are not listings.
    if (/^index\.html$|^__next/.test(name)) {
      const full = path.join(dir, name);
      if (!fs.statSync(full).isDirectory()) {
        sum += fs.statSync(full).size;
        files += 1;
      }
    }
  }
  return { sum, files };
}

/** Listing route dirs for one locale dir, in export order. */
function listingDirs(localeDir) {
  const dirs = [];
  const push = (d) => {
    const full = path.join(localeDir, d);
    // Anchor on the baked HTML: only real routes have one.
    if (fs.existsSync(path.join(full, 'index.html'))) dirs.push(full);
  };
  push('.');
  for (const sub of ['spots', 'mapa', 'explorar', 'modalidades']) {
    push(sub);
    const subFull = path.join(localeDir, sub);
    let entries;
    try {
      entries = fs.readdirSync(subFull, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('__next.')) {
        push(path.join(sub, e.name));
      }
    }
  }
  return dirs;
}

// Public data blobs in out/data/*.json — the client fetches these on every
// page load, so a size regression (like the 10 MB forecasts.json bake) is a
// download regression for every visitor even though no route dir changes.
// Budgets sit ~1.2x current sizes (wind-bias 2.0 MB, spots-index 1.0 MB,
// forecast-skill 0.03 MB, conditions 0.5 MB) — room for organic growth (more
// spots/hours), nowhere near enough for a doubling.
// forecast-skill is report-only since the 2026-09-18 split (raw series live
// in data-state/): if it ever returns near 1 MB the raw arrays leaked back.
// The aggregate forecasts.json (12 MB budget here until 2026-10-25) is no
// longer generated nor published — its budget moved to the per-spot files
// below (FORECAST_SPOT_*).
const DATA_FILE_BUDGETS_MB = {
  'conditions.json': 1,
  'spots-index.json': 1.5,
  'wind-bias.json': 2.5,
  'forecast-skill.json': 0.5,
  'climatology.json': 0.5,
  'air-quality.json': 0.2,
  'hfr-currents.json': 0.5,
  'water-quality.json': 0.5,
  // NHC cones simplificados (~150 pts) × poucas tempestades — ~6 KB típico.
  'storms.json': 0.2,
  // storm-state: {radar{state,distKm,...},warnLevel,inStormCone} × 185 — ~50 KB.
  'storm-state.json': 0.1,
  // sat-mtg: manifest de frames MTG-I1 (≤12 entradas) — os WebP em
  // data/sat-mtg/frames/ (~0.3 MB cada) ficam fora deste check; o tecto
  // deles está no sub-orçamento de check-data-history-budget.js.
  'sat-mtg.json': 0.1,
  // sea-grid (v3): vento GFS + ondulação WW3 × 17 instantes (0–48 h, 3 h) em
  // bytes base64 — Atlântico Norte inteiro em 0,5°/1°/2°, só nós de mar
  // (~7 300) → ~810 KB cru, ~380 KB gzip (pedido só com Vento/Ondulação
  // ligados no /mapa). 1 MB apanha uma regressão de formato (arrays de
  // números custariam > 5 MB) ou uma caixa fina maior sem rever o orçamento.
  'sea-grid.json': 1,
  // pressure-isobars (v1): contornos 2 em 2 hPa + centros H/L (GFS 1°, 17 frames 48 h)
  // — ~150–240 KB cru, ~45–75 KB gzip (lazy, só quando o utilizador liga Pressão no /mapa).
  'pressure-isobars.json': 0.45,
  // land-mask: máscara de terra do domínio do /mapa (transições por linha,
  // ~500 m) — ~26 KB cru, ~13 KB gzip. Estática (scripts/bake-land-mask.mjs).
  'land-mask.json': 0.05,
};

// Static geometry in out/geo/ that a route fetches on load. costa-home.json
// (#183): the home v6 coast map (land polygons of the PT coast, ~215 KB raw,
// ~70 KB gzip; fetched after first paint by CostaMapa3D). ~1.2x today's size:
// a finer simplification or a wider bbox must revisit the geometry, not this.
const GEO_FILE_BUDGETS_MB = {
  'costa-home.json': 0.26,
  // ocean-mask (#302): máscara do oceano do /mapa satélite (OSM ODbL,
  // scripts/bake-ocean-mask.mjs) — pedida só no basemap «Satélite», só a
  // região da vista. ~1.2x o tamanho actual de cada ficheiro (norte 401 KB,
  // algarve 212 KB, lisboa 176 KB, coarse 142 KB, aveiro 85 KB, alentejo
  // 67 KB, centro 59 KB): uma simplificação mais fina revê a geometria.
  'ocean-mask/index.json': 0.01,
  'ocean-mask/coarse.json': 0.18,
  'ocean-mask/norte.json': 0.5,
  'ocean-mask/aveiro.json': 0.11,
  'ocean-mask/centro.json': 0.08,
  'ocean-mask/lisboa.json': 0.22,
  'ocean-mask/alentejo.json': 0.09,
  'ocean-mask/algarve.json': 0.27,
};

// Per-spot hourly forecasts in data/forecasts/<id>.json — the only copy since
// the aggregate forecasts.json went away (2026-10-25). The spot page, compare
// and the home fetch ONE file per spot, so the per-file cap is what a visitor
// downloads; the folder total is what the ~30-min bot commits rewrite (it
// counts against the 32 MB tracked public/data budget of
// check-data-history-budget.js). On 2026-10-25: 189 files, 55–58 KB each,
// 10.5 MB in total. The hourly ensemble band (`ens`, see
// scripts/lib/ensembleQuantiles.js) cost +1.1 MB over 31,080 rows on
// 2026-09-25, which is why it is a compact 8-number array: a wider row format
// is the thing to measure, not a reason to raise these. 80 KB / 14 MB leave
// room for the rain/cloud fields of #218 PR 1 (~+5 KB per file) and a few more
// spots, not for a doubling.
const FORECAST_SPOT_FILE_BUDGET_KB = 80;
const FORECAST_SPOT_DIR_BUDGET_MB = 14;

const budgetBytes = BUDGET_MB * 1024 * 1024;
const breaches = [];
let checked = 0;
let dataChecked = 0;
let locales = [];
try {
  locales = fs.readdirSync(outDir);
} catch {
  // Data-only mode (update-data pipeline): no build output to check — the
  // data budgets below are the whole point of the run.
  if (!dataDirOverride) {
    console.error(`check-payload-budgets: out/ not found: ${outDir}`);
    process.exit(1);
  }
  console.log(`check-payload-budgets: no ${outDir} — data-file budgets only`);
}

for (const locale of locales) {
  const localeDir = path.join(outDir, locale);
  if (!fs.statSync(localeDir).isDirectory()) continue;
  if (!fs.existsSync(path.join(localeDir, 'index.html'))) continue; // not a locale root
  for (const dir of listingDirs(localeDir)) {
    const { sum, files } = dirPayloadBytes(dir);
    if (!files) continue;
    checked += 1;
    const mb = sum / (1024 * 1024);
    if (sum > budgetBytes) {
      breaches.push(
        `${path.relative(outDir, dir) || '/'}: ${mb.toFixed(1)} MB across ${files} payload file(s) > ${BUDGET_MB} MB budget`,
      );
    }
  }
}

const dataDir = dataDirOverride || path.join(outDir, 'data');
if (fs.existsSync(dataDir)) {
  for (const [name, budgetMb] of Object.entries(DATA_FILE_BUDGETS_MB)) {
    const full = path.join(dataDir, name);
    if (!fs.existsSync(full)) continue;
    dataChecked += 1;
    const mb = fs.statSync(full).size / (1024 * 1024);
    if (mb > budgetMb) {
      breaches.push(`data/${name}: ${mb.toFixed(1)} MB > ${budgetMb} MB budget`);
    }
  }
  const forecastsDir = path.join(dataDir, 'forecasts');
  if (fs.existsSync(forecastsDir)) {
    let total = 0;
    const tooBig = [];
    for (const f of fs.readdirSync(forecastsDir)) {
      if (!f.endsWith('.json')) continue;
      const size = fs.statSync(path.join(forecastsDir, f)).size;
      total += size;
      if (size > FORECAST_SPOT_FILE_BUDGET_KB * 1024) tooBig.push(`${f} ${(size / 1024).toFixed(0)} KB`);
    }
    dataChecked += 1;
    if (tooBig.length > 0) {
      breaches.push(
        `data/forecasts/: ${tooBig.length} file(s) > ${FORECAST_SPOT_FILE_BUDGET_KB} KB budget per spot (${tooBig.slice(0, 5).join(', ')}${tooBig.length > 5 ? ', …' : ''})`,
      );
    }
    const totalMb = total / (1024 * 1024);
    if (totalMb > FORECAST_SPOT_DIR_BUDGET_MB) {
      breaches.push(`data/forecasts/: ${totalMb.toFixed(1)} MB in total > ${FORECAST_SPOT_DIR_BUDGET_MB} MB budget`);
    }
  }
}

const geoDir = path.join(outDir, 'geo');
if (!dataDirOverride && fs.existsSync(geoDir)) {
  for (const [name, budgetMb] of Object.entries(GEO_FILE_BUDGETS_MB)) {
    const full = path.join(geoDir, name);
    if (!fs.existsSync(full)) continue;
    dataChecked += 1;
    const mb = fs.statSync(full).size / (1024 * 1024);
    if (mb > budgetMb) {
      breaches.push(`geo/${name}: ${mb.toFixed(2)} MB > ${budgetMb} MB budget`);
    }
  }
}

if (breaches.length > 0) {
  console.error(
    `check-payload-budgets: ${breaches.length} breach(es) — ` +
      'a route dir re-serializing spot-detail data (forecast rows?) or a ' +
      'data blob bloating client downloads:\n' +
      breaches.slice(0, 12).join('\n') +
      '\nDo NOT raise the budget to mask this: trim the loader (see ' +
      'src/lib/load-spot-data.ts — listings must use loadSpotListings, not loadSpotData) ' +
      'or the data generator that writes the oversized file.',
  );
  process.exit(1);
}
console.log(
  `check-payload-budgets: OK — ${checked} route dirs under ${BUDGET_MB} MB each, ${dataChecked} data file(s) within budget`,
);
