/**
 * VenTu — Evaluate email alerts (Phase C2 + E1c) + Telegram (MVP)
 *
 * E1: per-spot alert_subscriptions (legacy)
 * E1c: user_alert_prefs + user_favorites digest (one email per user)
 * Telegram: same E1c firing list → Bot API if chat linked
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY
 * Optional: TELEGRAM_BOT_TOKEN
 */

const fs = require('fs');
const path = require('path');

const CONDITIONS_PATH = path.join(__dirname, '../public/data/conditions.json');
const PIPELINE_META_PATH = path.join(__dirname, '../public/data/pipeline-meta.json');
const SPOTS_PATH = path.join(__dirname, '../src/lib/spots.ts');
const WARNINGS_PATH =
  process.env.IPMA_WARNINGS_OUTPUT_PATH || path.join(__dirname, '../public/data/warnings.json');
const COASTAL_WARNINGS_PATH =
  process.env.IH_COASTAL_WARNINGS_OUTPUT_PATH ||
  path.join(__dirname, '../public/data/ih-coastal-warnings.json');
const STORMS_PATH =
  process.env.NHC_STORMS_OUTPUT_PATH || path.join(__dirname, '../public/data/storms.json');
const SITE_URL = 'https://ventu.surf';
const FROM_EMAIL = process.env.RESEND_FROM || 'VenTu <alerts@ventu.surf>';
const COOLDOWN_MS = 3 * 60 * 60 * 1000;
const DIGEST_HOUR_LISBON = 7;

const { escapeHtml, safeLocale } = require('./lib/htmlEscape');
const { computeAlertScore, makeForecastReader, scoreToNota } = require('./lib/scoreSpotConditions');
const { seaWarningForSpot, seaWarningLine, seaWarningEmailLine } = require('./lib/ipmaWarnings');
const {
  coastalWarningsForSpot,
  coastalWarningLine,
} = require('./lib/ihCoastalWarnings');
const {
  sendTelegramMessage,
  fetchTelegramChatId,
} = require('./lib/telegram');
const { warningTriggersForSpot, triggerLines } = require('./lib/alertWarnTriggers');
const { guardAlertData } = require('./lib/alertDataGuard');

function loadEnvLocal() {
  const envPath = path.join(__dirname, '../.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf-8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 1) continue;
    const key = t.slice(0, i).trim();
    const val = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvLocal();

// Local runs must never send real e-mail/Telegram: .env.local carries the
// production keys (Resend, Telegram bot). CI provides its own secrets via the
// environment; outside CI, sends require an explicit opt-in so a local
// debugging run degrades to dry-run instead of mailing real subscribers.
if (!process.env.CI && process.env.VENTU_ALERTS_ALLOW_SEND !== '1') {
  console.warn(
    '  ⚠️ Local run without VENTU_ALERTS_ALLOW_SEND=1 — send credentials ignored (dry-run).',
  );
  delete process.env.RESEND_API_KEY;
  delete process.env.TELEGRAM_BOT_TOKEN;
}

/** Load baked IPMA/MeteoAlarm warnings (best-effort — alerts still fire without it). */
function loadWarnings() {
  try {
    if (fs.existsSync(WARNINGS_PATH)) {
      return JSON.parse(fs.readFileSync(WARNINGS_PATH, 'utf-8'));
    }
  } catch (err) {
    console.warn(`  ⚠️ Warnings not loaded (${err.message}) — «Mar perigoso» omitted.`);
  }
  return null;
}

/** Load baked IH coastal navigation warnings (best-effort, same as IPMA). */
function loadCoastalWarnings() {
  try {
    if (fs.existsSync(COASTAL_WARNINGS_PATH)) {
      return JSON.parse(fs.readFileSync(COASTAL_WARNINGS_PATH, 'utf-8'));
    }
  } catch (err) {
    console.warn(`  ⚠️ Coastal warnings not loaded (${err.message}) — IH nav warnings omitted.`);
  }
  return null;
}

/** Idade dos dados (fullUpdatedAt); sem ele os alertas de condições ficam suspensos. */
function loadPipelineMeta() {
  try {
    return JSON.parse(fs.readFileSync(PIPELINE_META_PATH, 'utf-8'));
  } catch (err) {
    console.warn(`  ⚠️ pipeline-meta.json not loaded (${err.message}).`);
    return null;
  }
}

/** Load baked NHC tropical storms (best-effort — B4 warn triggers degrade without it). */
function loadStorms() {
  try {
    if (fs.existsSync(STORMS_PATH)) {
      return JSON.parse(fs.readFileSync(STORMS_PATH, 'utf-8'));
    }
  } catch (err) {
    console.warn(`  ⚠️ Storms not loaded (${err.message}) — NHC cone triggers omitted.`);
  }
  return null;
}

function alertPath(locale, page, token) {
  const loc = safeLocale(locale);
  return `${SITE_URL}/${loc}/alerts/${page}/?token=${encodeURIComponent(token || '')}`;
}

function spotPath(locale, slug) {
  const loc = safeLocale(locale);
  return `${SITE_URL}/${loc}/spots/${encodeURIComponent(slug)}/`;
}

/**
 * Note appended to the score when the alert score was recalibrated by the
 * buoy layer — fresh reading («corrigido pela boia») or regional bias — so
 * the user sees the corrected score the next morning, not just the number.
 * @param {'observed' | 'bias-corrected' | 'forecast'} source
 * @param {boolean} isPt
 * @returns {string}
 */
function scoreSourceNote(source, isPt) {
  if (source === 'observed') {
    return isPt ? ' (corrigido pela boia)' : ' (buoy-corrected)';
  }
  if (source === 'bias-corrected') {
    return isPt ? ' (viés regional)' : ' (regional bias)';
  }
  return '';
}

function lisbonDateTimeParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
  };
}

/**
 * Digest after DIGEST_HOUR_LISBON (inclusive). Do not require exact hour === 7:
 * GitHub Actions schedules often slip past :30, and a strict hour match would
 * skip the daily digest until the next day.
 */
function isDigestWindow() {
  return lisbonDateTimeParts().hour >= DIGEST_HOUR_LISBON;
}

function alreadySentDigestToday(lastSentAt) {
  if (!lastSentAt) return false;
  return lisbonDateTimeParts(new Date(lastSentAt)).dateKey === lisbonDateTimeParts().dateKey;
}

function normalizeAlertMode(value) {
  return value === 'immediate' ? 'immediate' : 'digest';
}

function loadSpotMaps() {
  const content = fs.readFileSync(SPOTS_PATH, 'utf-8');
  // id and slug are always declared on the same line (`id: 'x', slug: 'y',`);
  // capture both in ONE match so the pairing can never diverge by index (the
  // old code collected all ids then all slugs and paired them by order, which
  // silently mispairs if a spot ever declares slug before id).
  const pairs = [
    ...content.matchAll(/id:\s*['"]([^'"]+)['"],\s*slug:\s*['"]([^'"]+)['"]/g),
  ];
  if (pairs.length === 0) {
    throw new Error(
      `loadSpotMaps: no id/slug pairs found in ${SPOTS_PATH} — format changed, regex drift?`,
    );
  }
  const slugToId = {};
  const idToSlug = {};
  for (const [, id, slug] of pairs) {
    slugToId[slug] = id;
    idToSlug[id] = slug;
  }
  return { slugToId, idToSlug };
}

function supabaseHeaders(key) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
}

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  return { url, key };
}

const SUPABASE_PAGE_SIZE = 1000;

/**
 * Lê uma tabela do PostgREST com paginação por `Range` (auditoria M6).
 *
 * Sem o header, o PostgREST corta silenciosamente ao default de 1000 rows —
 * acima disso os alertas das linhas seguintes deixavam de ser enviados sem
 * nenhum aviso. Pagina até vir uma página incompleta; `missing` distingue a
 * tabela inexistente (404) da lista vazia.
 */
async function fetchAllRows(table, query, { allow404 = false } = {}) {
  const { url, key } = getSupabaseConfig();
  const rows = [];
  for (let from = 0; ; from += SUPABASE_PAGE_SIZE) {
    const res = await fetch(
      `${url}/rest/v1/${table}?${query}`,
      {
        headers: { ...supabaseHeaders(key), Range: `${from}-${from + SUPABASE_PAGE_SIZE - 1}` },
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (allow404 && res.status === 404) return { rows, missing: true };
    if (!res.ok) throw new Error(`Supabase fetch failed (${table}): ${res.status}`);
    const page = await res.json();
    if (!Array.isArray(page)) {
      throw new Error(`Supabase fetch failed (${table}): resposta não-array`);
    }
    rows.push(...page);
    if (page.length < SUPABASE_PAGE_SIZE) return { rows, missing: false };
  }
}

async function fetchSubscriptions() {
  const { rows } = await fetchAllRows('alert_subscriptions', 'active=eq.true&select=*');
  return rows;
}

async function fetchUserAlertPrefs() {
  const { rows, missing } = await fetchAllRows('user_alert_prefs', 'active=eq.true&select=*', {
    allow404: true,
  });
  return missing ? [] : rows;
}

async function fetchUserFavorites(userId) {
  const { url, key } = getSupabaseConfig();
  const res = await fetch(
    `${url}/rest/v1/user_favorites?user_id=eq.${encodeURIComponent(userId)}&select=spot_id`,
    { headers: supabaseHeaders(key), signal: AbortSignal.timeout(30_000) },
  );
  if (!res.ok) return [];
  const rows = await res.json();
  return rows.map((r) => r.spot_id);
}

/** Plain-text fallback from HTML — filters penalizam HTML-only bulk mail.
 *  Delegação na lib partilhada: uma só passagem de descodificação e contrato
 *  «sem `<`/`>`» (CodeQL js/incomplete-multi-character-sanitization). */
const { htmlToText } = require('./lib/sanitizeText');

/**
 * @param {string} to
 * @param {string} subject
 * @param {string} html
 * @param {{ unsubscribeUrl?: string }} [opts] - unsubscribeUrl adds a
 *   List-Unsubscribe header. Prefer HTTPS unsubscribe over HTML-body-only.
 *   Do not set List-Unsubscribe-Post: site is static export and cannot
 *   handle RFC 8058 one-click POST.
 */
async function sendEmail(to, subject, html, opts = {}) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn('  ⚠️ RESEND_API_KEY missing — dry run only');
    console.log(`  → Would email ${to}: ${subject}`);
    return false;
  }

  // reply_to: alerts@ventu.surf não é uma caixa real — as respostas iam dar
  // bounce. Cloudflare Email Routing entrega contacto@ à caixa do operador.
  const payload = {
    from: FROM_EMAIL,
    reply_to: process.env.RESEND_REPLY_TO || 'contacto@ventu.surf',
    to: [to],
    subject,
    html,
    text: htmlToText(html),
  };
  // Static export (output: 'export') — no server to handle RFC 8058 one-click POST.
  // Keep List-Unsubscribe (HTTPS link) only; do not advertise List-Unsubscribe-Post.
  if (opts.unsubscribeUrl) {
    payload.headers = {
      'List-Unsubscribe': `<${opts.unsubscribeUrl}>`,
    };
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Resend ${res.status}: ${body}`);
  }
  return true;
}

async function markLegacySent(id) {
  const { url, key } = getSupabaseConfig();
  const safeId = Number(id);
  if (!Number.isFinite(safeId)) throw new Error(`Invalid subscription id: ${id}`);
  await fetch(`${url}/rest/v1/alert_subscriptions?id=eq.${safeId}`, {
    method: 'PATCH',
    signal: AbortSignal.timeout(30_000),
    headers: {
      ...supabaseHeaders(key),
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({ last_sent_at: new Date().toISOString() }),
  });
}

async function markUserPrefsSent(userId) {
  const { url, key } = getSupabaseConfig();
  await fetch(
    `${url}/rest/v1/user_alert_prefs?user_id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      signal: AbortSignal.timeout(30_000),
      headers: {
        ...supabaseHeaders(key),
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        last_sent_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
    },
  );
}

/**
 * How long before an address may receive another verification email.
 */
const VERIFICATION_RETRY_MS = 24 * 60 * 60 * 1000;
/**
 * Upper bound of verification emails per run (H2). A hostile caller can mint
 * pending rows for many distinct victim addresses in one burst; this caps how
 * much of the Resend quota a single cron pass can burn on them. Leftover
 * pending rows are picked up by the next pass (cron runs every 3h).
 */
const MAX_VERIFICATION_SENDS_PER_RUN = 100;

/**
 * Pick WHICH pending (unverified) subscriptions get a verification email.
 *
 * H2: verification is decided per ADDRESS, never per row. The old logic
 * (one send per row, each row with its own `last_sent_at`) let an attacker
 * subscribe the same victim address to N spots and turn VenTu into a relay
 * that mailed that victim N times a day. Rules:
 *   - one target address per run, using the MOST RECENT send across all of
 *     that address's rows as the 24h cooldown clock;
 *   - an address mailed in the last 24h is skipped entirely;
 *   - at most `cap` addresses per run.
 *
 * Pure (no I/O) so it is unit-testable.
 *
 * @param {Array<{ id: number|string, email?: string, verified?: boolean, last_sent_at?: string|null }>} subs
 * @param {number} [now] epoch ms
 * @param {number} [cap] max addresses per run
 * @returns {Array} one row per address, in input order
 */
function selectVerificationTargets(subs, now = Date.now(), cap = MAX_VERIFICATION_SENDS_PER_RUN) {
  const rows = Array.isArray(subs) ? subs.filter((s) => s && !s.verified && s.email) : [];
  const keyOf = (sub) => String(sub.email).trim().toLowerCase();

  // Most recent verification send per address, across ALL its rows.
  const lastSentByEmail = new Map();
  for (const sub of rows) {
    const at = sub.last_sent_at ? Date.parse(sub.last_sent_at) : 0;
    const last = Number.isFinite(at) ? at : 0;
    const key = keyOf(sub);
    if (last > (lastSentByEmail.get(key) ?? 0)) lastSentByEmail.set(key, last);
  }

  const targets = [];
  const picked = new Set();
  for (const sub of rows) {
    const key = keyOf(sub);
    if (picked.has(key)) continue;
    if (now - (lastSentByEmail.get(key) ?? 0) <= VERIFICATION_RETRY_MS) continue;
    picked.add(key);
    targets.push(sub);
    if (targets.length >= cap) break;
  }
  return targets;
}

async function sendLegacyVerification(sub) {
  const isPt = sub.locale !== 'en';
  const link = alertPath(sub.locale, 'confirm', sub.verify_token);
  const unsub = alertPath(sub.locale, 'unsubscribe', sub.verify_token);
  const slug = escapeHtml(sub.spot_slug);
  const sport = escapeHtml(sub.sport);
  const minScore = escapeHtml(scoreToNota(sub.min_score));
  const subject = isPt ? 'Confirma o teu alerta VenTu' : 'Confirm your VenTu alert';
  const html = isPt
    ? `<p>Confirma o alerta para <strong>${slug}</strong> (${sport}, nota ≥ ${minScore}/10):</p><p><a href="${link}">Confirmar alerta</a></p>`
    : `<p>Confirm alert for <strong>${slug}</strong> (${sport}, rating ≥ ${minScore}/10):</p><p><a href="${link}">Confirm alert</a></p>`;
  await sendEmail(sub.email, subject, html, { unsubscribeUrl: unsub });
}

async function sendUserVerification(pref, favoriteCount) {
  const isPt = pref.locale !== 'en';
  const mode = normalizeAlertMode(pref.alert_mode);
  const link = alertPath(pref.locale, 'confirm', pref.verify_token);
  const unsub = alertPath(pref.locale, 'unsubscribe', pref.verify_token);
  const sport = escapeHtml(pref.sport);
  const minScore = escapeHtml(scoreToNota(pref.min_score));
  const count = escapeHtml(favoriteCount);
  const subject = isPt
    ? 'Confirma alertas VenTu nos teus favoritos'
    : 'Confirm VenTu alerts on your favorites';
  const freqNote = isPt
    ? mode === 'immediate'
      ? 'alertas imediatos (máx. 1×/3h)'
      : 'resumo diário (~7h30)'
    : mode === 'immediate'
      ? 'immediate alerts (max once per 3h)'
      : 'daily digest (~7:30 AM)';
  const warnNote = pref.warn === true ? (isPt ? ' + avisos oficiais' : ' + official warnings') : '';
  const html = isPt
    ? `<p>Confirma alertas por email para <strong>${count}</strong> spot(s) favorito(s) (${sport}, nota ≥ ${minScore}/10, ${freqNote}${warnNote}):</p><p><a href="${link}">Confirmar alertas</a></p>`
    : `<p>Confirm email alerts for <strong>${count}</strong> favorite spot(s) (${sport}, rating ≥ ${minScore}/10, ${freqNote}${warnNote}):</p><p><a href="${link}">Confirm alerts</a></p>`;
  await sendEmail(pref.email, subject, html, { unsubscribeUrl: unsub });
}

/**
 * Nota de um alerta: hora corrente da previsão (quando `opts.forecastFor`) +
 * observações frescas; `null` de noite (sem avaliação de condições — os avisos
 * oficiais seguem pelo `warn`). Conta as noites em `stats.nightSkipped`.
 * `opts.suspendConditions` (dados velhos, ver alertDataGuard.js) → `null`.
 */
function scoreForAlert(spotId, sport, conditions, opts, stats) {
  if (opts.suspendConditions) return null;
  const r = computeAlertScore(spotId, sport, conditions, { nowMs: opts.nowMs, forecastFor: opts.forecastFor });
  if (r && r.night) {
    if (stats) stats.nightSkipped = (stats.nightSkipped || 0) + 1;
    return null;
  }
  return r;
}

async function evaluateLegacySubscriptions(slugToId, conditions, warnings, coastal, opts = {}) {
  const subs = await fetchSubscriptions();
  let sent = 0;
  const stats = { nightSkipped: 0 };

  // H2: verification mail is selected per address (see selectVerificationTargets)
  // so multiple pending rows for one address can never multiply into a flood.
  const verificationTargets = new Set(
    selectVerificationTargets(subs).map((sub) => sub.id),
  );
  let verificationSent = 0;

  for (const sub of subs) {
    if (!sub.verified) {
      if (verificationTargets.has(sub.id)) {
        await sendLegacyVerification(sub);
        await markLegacySent(sub.id);
        verificationSent++;
      }
      continue;
    }

    const lastSent = sub.last_sent_at ? new Date(sub.last_sent_at).getTime() : 0;
    if (Date.now() - lastSent < COOLDOWN_MS) continue;

    const spotId = slugToId[sub.spot_slug];
    if (!spotId) continue;

    const scored = scoreForAlert(spotId, sub.sport, conditions, opts, stats);
    if (scored === null || scored.score < sub.min_score) continue;
    const score = scoreToNota(scored.score);
    const sourceNote = scoreSourceNote(scored.source, sub.locale !== 'en');

    const isPt = sub.locale !== 'en';
    const spotUrl = spotPath(sub.locale, sub.spot_slug);
    const unsub = alertPath(sub.locale, 'unsubscribe', sub.verify_token);
    const slug = escapeHtml(sub.spot_slug);
    const sport = escapeHtml(sub.sport);
    const minScore = escapeHtml(scoreToNota(sub.min_score));
    const seaWarn = seaWarningForSpot(warnings, spotId);
    // Email: linha «Mar perigoso» com área + texto oficial do IPMA (contexto
    // além do rótulo compacto); o Telegram continua compacto.
    const seaHtml = seaWarn
      ? `<p><strong>${escapeHtml(seaWarningEmailLine(seaWarn, isPt))}</strong></p>`
      : '';
    const coastalWarn = coastalWarningsForSpot(coastal, spotId);
    const coastalHtml = coastalWarn.length
      ? `<p><strong>${escapeHtml(coastalWarningLine(coastalWarn, isPt))}</strong></p>`
      : '';
    const subject = `VenTu — ${sub.spot_slug}: ${score}/10 (${sub.sport})`;
    const html = `${seaHtml}${coastalHtml}${isPt
      ? `<p>Condições boas em <strong>${slug}</strong>!</p><p>Nota ${sport}: <strong>${score}</strong>/10${sourceNote} (limiar ${minScore}/10)</p><p><a href="${spotUrl}">Ver spot</a></p><p><a href="${unsub}">Cancelar alerta</a></p>`
      : `<p>Good conditions at <strong>${slug}</strong>!</p><p>${sport} rating: <strong>${score}</strong>/10${sourceNote} (threshold ${minScore}/10)</p><p><a href="${spotUrl}">View spot</a></p><p><a href="${unsub}">Unsubscribe</a></p>`}`;

    const ok = await sendEmail(sub.email, subject, html, { unsubscribeUrl: unsub });
    if (ok) {
      await markLegacySent(sub.id);
      sent++;
    }
  }

  return {
    legacyCount: subs.length,
    legacySent: sent,
    legacyVerificationSent: verificationSent,
    legacyNightSkipped: stats.nightSkipped,
  };
}

async function evaluateUserFavoritesAlerts(idToSlug, conditions, warnings, coastal, storms, opts = {}) {
  const prefs = await fetchUserAlertPrefs();
  const stats = { nightSkipped: 0 };
  let sent = 0;
  let warnSent = 0;
  let digestSkipped = 0;
  let immediateSkipped = 0;

  for (const pref of prefs) {
    const favoriteIds = await fetchUserFavorites(pref.user_id);
    const favoriteCount = favoriteIds.length;
    const mode = normalizeAlertMode(pref.alert_mode);

    if (!pref.verified) {
      if (favoriteCount === 0) continue;
      const lastSent = pref.last_sent_at ? new Date(pref.last_sent_at).getTime() : 0;
      if (Date.now() - lastSent > 24 * 60 * 60 * 1000) {
        await sendUserVerification(pref, favoriteCount);
        await markUserPrefsSent(pref.user_id);
      }
      continue;
    }

    if (favoriteCount === 0) continue;

    const firing = [];
    // B4: com `warn` opt-in, um favorito com aviso oficial activo (IPMA
    // laranja/vermelho, perigo §0 do IH, cone NHC) dispara o alerta mesmo
    // com score baixo. Sem a flag/coluna → comportamento E1c intacto.
    const warned = [];
    for (const spotId of favoriteIds) {
      const slug = idToSlug[spotId] || spotId;
      const triggers =
        pref.warn === true
          ? warningTriggersForSpot({ warnings, coastal, storms }, spotId)
          : [];
      const scored = scoreForAlert(spotId, pref.sport, conditions, opts, stats);
      if (scored !== null && scored.score >= pref.min_score) {
        firing.push({
          slug,
          score: scored.score,
          source: scored.source,
          seaWarn: seaWarningForSpot(warnings, spotId),
          coastalWarn: coastalWarningsForSpot(coastal, spotId),
          triggers,
        });
      } else if (triggers.length > 0) {
        warned.push({ slug, triggers });
      }
    }

    if (firing.length === 0 && warned.length === 0) continue;

    const lastSent = pref.last_sent_at ? new Date(pref.last_sent_at).getTime() : 0;

    if (mode === 'digest') {
      if (!isDigestWindow()) {
        digestSkipped++;
        continue;
      }
      if (alreadySentDigestToday(pref.last_sent_at)) {
        digestSkipped++;
        continue;
      }
    } else {
      if (Date.now() - lastSent < COOLDOWN_MS) {
        immediateSkipped++;
        continue;
      }
    }

    const isPt = pref.locale !== 'en';
    const unsub = alertPath(pref.locale, 'unsubscribe', pref.verify_token);
    const anySea = firing.some((f) => f.seaWarn);
    const anyCoastal = firing.some((f) => f.coastalWarn.length > 0);
    const anyWarn = warned.length > 0 || firing.some((f) => f.triggers.length > 0);

    let subject;
    if (firing.length === 0) {
      // Só avisos — o assunto é o próprio aviso.
      subject = isPt
        ? `VenTu — ⚠️ aviso oficial em ${warned.length} favorito(s)`
        : `VenTu — ⚠️ official warning on ${warned.length} favorite(s)`;
    } else {
      subject =
        `${anySea ? (isPt ? '⚠️ Mar perigoso — ' : '⚠️ Dangerous sea — ') : anyCoastal ? (isPt ? '⚠️ Aviso à navegação (IH) — ' : '⚠️ Coastal warning (IH) — ') : ''}` +
        (mode === 'digest'
          ? isPt
            ? `VenTu — bom dia: ${firing.length} favorito(s) a bombar`
            : `VenTu — morning: ${firing.length} favorite(s) firing`
          : isPt
            ? `VenTu — ${firing.length} favorito(s) a bombar`
            : `VenTu — ${firing.length} favorite(s) firing`);
      if (anyWarn && !subject.startsWith('⚠️')) subject = `⚠️ ${subject}`;
    }

    const intro =
      firing.length === 0
        ? isPt
          ? '<p>Avisos oficiais em vigor nos teus favoritos:</p>'
          : '<p>Official warnings in force on your favorites:</p>'
        : mode === 'digest'
          ? isPt
            ? '<p>Resumo diário dos teus favoritos com condições boas agora:</p>'
            : '<p>Daily digest of your favorites with good conditions right now:</p>'
          : isPt
            ? '<p>Condições boas nos teus favoritos:</p>'
            : '<p>Good conditions on your favorites:</p>';

    const items = firing
      .map(({ slug, score, source, seaWarn, coastalWarn, triggers }) => {
        const spotUrl = spotPath(pref.locale, slug);
        const note = scoreSourceNote(source, isPt);
        // Email (items do digest/imediato): linha com área + texto oficial.
        const seaLine = seaWarningEmailLine(seaWarn, isPt);
        const coastalLine = coastalWarningLine(coastalWarn, isPt);
        const warnLines = triggerLines(triggers, isPt, 'email');
        const safetyLine = [seaLine, coastalLine, ...warnLines]
          .filter(Boolean)
          .map(escapeHtml)
          .join('<br/>');
        return `<li><a href="${spotUrl}"><strong>${escapeHtml(slug)}</strong></a> — ${escapeHtml(scoreToNota(score))}/10${note}${safetyLine ? `<br/><strong>${safetyLine}</strong>` : ''}</li>`;
      })
      .join('');

    // Favoritos que só têm aviso (score abaixo do limiar) — sem score.
    const warnedItems = warned
      .map(({ slug, triggers }) => {
        const spotUrl = spotPath(pref.locale, slug);
        const lines = triggerLines(triggers, isPt, 'email').map(escapeHtml).join('<br/>');
        return `<li><a href="${spotUrl}"><strong>${escapeHtml(slug)}</strong></a><br/><strong>${lines}</strong></li>`;
      })
      .join('');

    const html = `${intro}<ul>${items}${warnedItems}</ul><p><a href="${unsub}">${isPt ? 'Cancelar alertas' : 'Unsubscribe'}</a></p>`;

    const ok = await sendEmail(pref.email, subject, html, { unsubscribeUrl: unsub });

    // Same firing list → Telegram if account linked (best-effort)
    const { url, key } = getSupabaseConfig();
    const chatId = await fetchTelegramChatId(url, key, pref.user_id);
    let tgOk = false;
    if (chatId) {
      const tgLines = firing
      .map(({ slug, score, source, seaWarn, coastalWarn, triggers }) => {
        const line = `• ${slug} — ${scoreToNota(score)}/10${scoreSourceNote(source, isPt)}`;
        const safetyLine = [
          seaWarningLine(seaWarn, isPt),
          coastalWarningLine(coastalWarn, isPt),
          ...triggerLines(triggers, isPt),
        ]
          .filter(Boolean)
          .join('\n  ');
        return safetyLine ? `${line}\n  ${safetyLine}` : line;
      })
      .join('\n');
      const tgWarnLines = warned
        .map(
          ({ slug, triggers }) =>
            `• ${slug}\n  ${triggerLines(triggers, isPt).join('\n  ')}`,
        )
        .join('\n');
      const allTgLines = [tgLines, tgWarnLines].filter(Boolean).join('\n');
      // Resumo dos avisos costeiros no DIGEST (não só na linha de cada spot):
      // um bloco agregado por refs distintos, antes das linhas por spot.
      const coastalSummary = mode === 'digest' ? buildCoastalDigestSummary(firing, isPt) : '';
      const tgHead =
        firing.length === 0
          ? isPt
            ? `VenTu — ⚠️ aviso oficial em ${warned.length} favorito(s)`
            : `VenTu — ⚠️ official warning on ${warned.length} favorite(s)`
          : isPt
            ? `VenTu — ${firing.length} favorito(s) a bombar`
            : `VenTu — ${firing.length} favorite(s) firing`;
      const tgText = `${tgHead}${coastalSummary ? `\n\n${coastalSummary}` : ''}\n\n${allTgLines}\n\n${SITE_URL}/${safeLocale(pref.locale)}/favorites/`;
      try {
        tgOk = await sendTelegramMessage(chatId, tgText);
      } catch (err) {
        console.warn(`  ⚠️ Telegram failed for ${pref.user_id}: ${err.message}`);
      }
    }

    if (ok || tgOk) {
      await markUserPrefsSent(pref.user_id);
      sent++;
      if (anyWarn) warnSent++;
    }
  }

  return {
    userPrefsCount: prefs.length,
    userDigestSent: sent,
    userWarnSent: warnSent,
    digestSkipped,
    immediateSkipped,
    nightSkipped: stats.nightSkipped,
  };
}

/**
 * Resumo agregado dos avisos costeiros para o digest do Telegram — refs
 * DISTINTOS em vigor nos spots a disparar (uma ref repetida em vários spots
 * conta uma vez). Devolve '' sem avisos.
 *
 * @param {Array<{ coastalWarn: Array<{ id: number, ref?: string }> }>} firing
 * @param {boolean} isPt
 * @returns {string}
 */
function buildCoastalDigestSummary(firing, isPt) {
  const refs = [...new Set(
    (firing || []).flatMap((f) =>
      (f.coastalWarn || []).map((w) => w.ref || `AVISO ${w.id}`),
    ),
  )];
  if (refs.length === 0) return '';
  return isPt
    ? `⚓ Avisos à navegação costeiros (IH) em vigor na tua zona: ${refs.join(' · ')}`
    : `⚓ Coastal navigation warnings (IH) in force in your area: ${refs.join(' · ')}`;
}

async function main() {
  console.log('🔔 VenTu — Evaluate alerts\n');

  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.log(
      '⏭️  Supabase not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY) — skip alerts.',
    );
    return;
  }

  // A leitura de /start corre no passo anterior do mesmo workflow
  // (evaluate-alerts.yml, `npm run telegram:poll`) — um só leitor do offset
  // do Supabase, e sempre ANTES desta avaliação: um /start que chegue no
  // tick já tem a conta ligada quando os canais são escolhidos aqui. O
  // avaliador só envia (sendTelegramMessage/fetchTelegramChatId) para
  // chats já ligados.
  const { slugToId, idToSlug } = loadSpotMaps();
  const conditions = JSON.parse(fs.readFileSync(CONDITIONS_PATH, 'utf-8'));

  const nowMs = Date.now();
  const { suspendConditions, warnings, coastal, storms, notes } = guardAlertData(
    {
      meta: loadPipelineMeta(),
      warnings: loadWarnings(),
      coastal: loadCoastalWarnings(),
      storms: loadStorms(),
    },
    nowMs,
  );
  for (const note of notes) console.log(`::warning::Alertas: ${note}`);
  if (suspendConditions) {
    console.log(
      `::warning::Alertas de boas condições suspensos: ${suspendConditions}. Os avisos oficiais em vigor continuam a ser enviados.`,
    );
  }
  // Hora corrente da previsão por spot (+ observações frescas do conditions);
  // noite (sol < −0,8°) sem avaliação de condições — avisos oficiais seguem.
  const scoreOpts = {
    nowMs,
    suspendConditions,
    forecastFor: makeForecastReader(path.dirname(CONDITIONS_PATH)),
  };
  const legacy = await evaluateLegacySubscriptions(slugToId, conditions, warnings, coastal, scoreOpts);
  const e1c = await evaluateUserFavoritesAlerts(
    idToSlug,
    conditions,
    warnings,
    coastal,
    storms,
    scoreOpts,
  );

  console.log(`  Legacy subscriptions: ${legacy.legacyCount}`);
  console.log(`  User alert prefs (E1c): ${e1c.userPrefsCount}`);
  if (e1c.userWarnSent > 0) {
    console.log(`  Warn alerts (official warnings, score-independent): ${e1c.userWarnSent}`);
  }
  if (e1c.digestSkipped > 0) {
    console.log(`  Digest skipped (outside window or already sent today): ${e1c.digestSkipped}`);
  }
  if (e1c.immediateSkipped > 0) {
    console.log(`  Immediate skipped (3h cooldown): ${e1c.immediateSkipped}`);
  }
  const night = (legacy.legacyNightSkipped || 0) + (e1c.nightSkipped || 0);
  if (night > 0) {
    console.log(`  Night (sun < −0.8°): ${night} score evaluation(s) skipped — official warnings unaffected`);
  }
  if (legacy.legacyVerificationSent > 0) {
    console.log(`  Verification emails sent (1 per address): ${legacy.legacyVerificationSent}`);
  }
  console.log(`\n✅ Alerts sent: ${legacy.legacySent + e1c.userDigestSent}`);
}

// Guard require.main: o script só corre sozinho (CLI/workflow). Requerido por
// testes unit (buildCoastalDigestSummary) não dispara Supabase/rede.
if (require.main === module) {
  main().catch((e) => {
    console.error('❌', e.message);
    process.exit(1);
  });
}

module.exports = {
  buildCoastalDigestSummary,
  evaluateUserFavoritesAlerts,
  selectVerificationTargets,
  VERIFICATION_RETRY_MS,
  MAX_VERIFICATION_SENDS_PER_RUN,
  fetchAllRows,
  SUPABASE_PAGE_SIZE,
};
