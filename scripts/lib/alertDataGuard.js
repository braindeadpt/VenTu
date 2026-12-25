/**
 * Os alertas só dizem «há boas condições» com dados frescos.
 *
 * Porquê: de 22 nov a 25 dez 2026 o evaluate-alerts leu o public/data da main,
 * congelado desde que os bots passaram a escrever na ventu-data, e nada o
 * assinalou. Além disso, um alerta de boas condições sem avisos do mar recentes
 * pode mandar alguém para a água sem a linha «Mar perigoso».
 *
 * Os avisos oficiais ainda dentro da validade continuam a sair: calá-los seria
 * o contrário de seguro.
 */

/** Acima do máximo entre updates completos (4,5 h de noite, updateSchedule.js). */
const MAX_CONDITIONS_AGE_H = 6;
/** Igual ao TTL_WARNINGS_H do validate-generated-data.js. */
const MAX_SEA_WARNINGS_AGE_H = 6;
/** Um dia sem leitura: já não se pode dizer que um aviso «está em vigor». */
const MAX_OFFICIAL_AGE_H = 24;

/** Idade em horas; Infinity se a data faltar ou for inválida. */
function ageHours(iso, nowMs) {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? (nowMs - t) / 3_600_000 : Infinity;
}

const describeAge = (h) => (Number.isFinite(h) ? `${h.toFixed(1)} h` : 'idade desconhecida');

/**
 * @param {{ meta?: object|null, warnings?: object|null, coastal?: object|null, storms?: object|null }} data
 * @param {number} [nowMs]
 * @returns {{ suspendConditions: string|null, warnings: object|null, coastal: object|null,
 *   storms: object|null, notes: string[] }} `suspendConditions` é o motivo, ou null
 */
function guardAlertData(data, nowMs = Date.now()) {
  const reasons = [];
  const conditionsAge = ageHours(data.meta?.fullUpdatedAt, nowMs);
  if (conditionsAge > MAX_CONDITIONS_AGE_H) {
    reasons.push(`condições com ${describeAge(conditionsAge)}`);
  }
  const warningsAge = ageHours(data.warnings?.fetchedAt, nowMs);
  if (warningsAge > MAX_SEA_WARNINGS_AGE_H) {
    reasons.push(`avisos do mar com ${describeAge(warningsAge)}`);
  }

  const notes = [];
  const official = (name, source) => {
    if (!source) return null;
    const age = ageHours(source.fetchedAt, nowMs);
    if (age <= MAX_OFFICIAL_AGE_H) return source;
    notes.push(`${name} ignorados (${describeAge(age)})`);
    return null;
  };

  return {
    suspendConditions: reasons.length > 0 ? reasons.join(' e ') : null,
    warnings: official('avisos IPMA', data.warnings),
    coastal: official('avisos costeiros IH', data.coastal),
    storms: official('ciclones NHC', data.storms),
    notes,
  };
}

module.exports = {
  MAX_CONDITIONS_AGE_H,
  MAX_SEA_WARNINGS_AGE_H,
  MAX_OFFICIAL_AGE_H,
  guardAlertData,
};
