/**
 * Smart Default de modalidade na 1.ª visita da Home v6 + sinal discreto da outra modalidade.
 *
 * Regra (Opção B):
 *  - Se o utilizador não tem preferência guardada (`ventu.modalidade`) nem `?d=`,
 *    avaliamos `kite` (`MODALIDADE_OMISSAO`) e `surf` no bloco `dados` (de dia = bloco
 *    actual; à noite = próximo bloco com luz, ex. amanhã de manhã).
 *  - Se `kite` está abaixo de `DA` (< 5, «Fraco» / «Não dá») E `surf` está a dar
 *    (>= 5, «Dá» / «Bom» / «Muito bom»), arrancamos em `'surf'` — SEM gravar no
 *    `localStorage`.
 *  - Caso contrário (kite já dá >= 5, OU nenhuma das duas dá >= 5), mantemos `'kite'`.
 *
 * Sinal discreto no hero (`outraModalidadeDisponivel`):
 *  - Só devolve a outra modalidade quando a modalidade activa tem nota < `DA` (< 5)
 *    E a outra modalidade no mesmo bloco `dados` tem nota >= `DA` (>= 5).
 */
import { DA, MODALIDADE_OMISSAO, type BandaK, type Modalidade } from '@/lib/modalidades';
import type { MapDifficultyFilter } from '@/lib/mapDifficulty';
import { estadoHome, type EstadoHome } from './estadoHome';
import type { Modelo } from './homeV6';

export const OUTRA_MODALIDADE: Record<Modalidade, Modalidade> = {
  kite: 'surf',
  surf: 'kite',
};

export interface OutraModalidadeInfo {
  d: Modalidade;
  n: number;
  b: BandaK;
}

/**
 * Escolhe a modalidade inicial para uma 1.ª visita sem preferência explícita.
 * Pura e determinística — corre igual no SSG e no cliente (zero React #418).
 */
export function escolherModalidadeInicial(
  M: Modelo,
  agoraI: number,
  bPedido?: string | null,
  nivel?: MapDifficultyFilter | null,
): Modalidade {
  if (!M.spots.length) return MODALIDADE_OMISSAO;
  const eKite = estadoHome(M, MODALIDADE_OMISSAO, agoraI, bPedido ?? null, nivel);
  const nKite = eKite.top[0]?.n ?? -1;
  if (nKite >= DA) return MODALIDADE_OMISSAO;

  const alt = OUTRA_MODALIDADE[MODALIDADE_OMISSAO];
  const eAlt = estadoHome(M, alt, agoraI, bPedido ?? null, nivel);
  const nAlt = eAlt.top[0]?.n ?? -1;
  if (nAlt >= DA) return alt;

  return MODALIDADE_OMISSAO;
}

/**
 * Devolve os dados do pill de atalho para a outra modalidade quando a modalidade
 * activa está fraca (`< DA`, i.e., `< 5`) e a outra está a dar (`>= DA`, i.e., `>= 5`)
 * no mesmo bloco `dados`. Devolve `null` em todos os restantes casos.
 */
export function outraModalidadeDisponivel(
  M: Modelo,
  E: EstadoHome,
  nivel?: MapDifficultyFilter | null,
): OutraModalidadeInfo | null {
  if (!M.spots.length || !E.dados) return null;
  const nAtiva = E.top[0]?.n ?? null;
  if (nAtiva == null || nAtiva >= DA) return null;

  const outraD = OUTRA_MODALIDADE[E.d];
  const eOutra = estadoHome(M, outraD, E.agoraI, E.bId, nivel);
  const topOutra = eOutra.top[0];
  if (!topOutra || topOutra.n == null || topOutra.n < DA) return null;

  return {
    d: outraD,
    n: topOutra.n,
    b: topOutra.b,
  };
}
