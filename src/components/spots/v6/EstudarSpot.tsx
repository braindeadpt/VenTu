/**
 * «Estudar o spot» (#184): `<details>` recolhível com a ficha técnica da praia
 * (orientação, janela de ondulação, terral, regra da modalidade, maré, água,
 * atenção, sol). A tabela hora a hora vive sempre visível em `TabelaHorariaV6`.
 */
import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  MOTOR,
  defDe,
  MODALIDADES_DEF,
  type DefModalidade,
  type DefOnda,
  type DefPlana,
  type DefVento,
} from '@/lib/modalidades';
import type { SpotModalidadeAtiva } from '@/lib/spotV6Modalidade';
import type { HoraSpot } from '@/lib/horaSpot';
import type { EditorialSpot } from '@/lib/spotEditorial';
import { diaCurto, fmtNum, rumo } from '@/lib/spotVeredicto';
import { fmtCopy, type SpotPageV6Copy } from '@/lib/translations/spotPage/v6';

export interface EstudarSpotProps {
  horas: readonly HoraSpot[];
  d: SpotModalidadeAtiva;
  ed: EditorialSpot;
  sol: Record<string, { nascer: string; por: string }>;
  atencao: string | null;
  melhorMare: string | null;
  copy: SpotPageV6Copy;
  locale: string;
  abertoInicial?: boolean;
  /** O que se mede e o que se sabe (opcional dentro do details; na v6 #459 vive visível fora). */
  extra?: ReactNode;
}

function regraTxt(d: SpotModalidadeAtiva, c: SpotPageV6Copy, locale: string): string {
  const P: DefModalidade =
    d === 'wakeboard' || d === 'sup'
      ? (MODALIDADES_DEF.def.wakeboard as DefPlana)
      : d === 'foil'
        ? defDe('wing')
        : defDe(d);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  if (P.logica === 'plana') {
    const [, hi] = MOTOR.intervaloDa(P.vento);
    return fmtCopy(c.regraPlana, { hi: Math.floor(hi ?? 12) });
  }
  if (P.logica === 'vento') {
    const pv = P as DefVento;
    const [lo, hi] = MOTOR.intervaloDa(pv.vento);
    return fmtCopy(c.regraVento, {
      lo: Math.ceil(lo ?? 0),
      hi: hi == null ? '' : fmtCopy(c.regraVentoHi, { hi: Math.floor(hi) }),
      tecto: pv.tecto[0],
    });
  }
  const po = P as DefOnda;
  const [lo, hi] = MOTOR.intervaloDa(po.tamanho);
  return fmtCopy(c.regraOnda, {
    lo: fmtNum(r1(lo ?? 0), locale),
    hi: hi == null ? '' : fmtCopy(c.regraOndaHi, { hi: fmtNum(r1(hi), locale) }),
    bom: po.periodo.bom,
  });
}

export default function EstudarSpot({ horas, d, ed, sol, atencao, melhorMare, copy: c, locale, abertoInicial, extra }: EstudarSpotProps) {
  const agua = horas.find((h) => typeof h.agua === 'number')?.agua;
  return (
    <details className="estudo" id="estudo" open={abertoInicial || undefined} data-testid="estudar-spot">
      <summary>
        <h2>{c.estudar}</h2>
        <span className="mais">{c.regrasPraia}</span>
        <ChevronDown strokeWidth={2.4} aria-hidden="true" />
      </summary>
      <div className="corpo">
        <dl className="praia">
          <dt>{c.viradaA}</dt>
          <dd>
            {ed.aguaInterior ? c.aguaInterior : `${rumo(ed.praiaVirada)} (${ed.praiaVirada}°)`}
          </dd>
          {ed.aguaInterior ? null : (
            <>
          <dt>{c.ventoBom}</dt>
          <dd>
            {fmtCopy(c.ventoBomTxt, { a: rumo(ed.kite.bom[0]), b: rumo(ed.kite.bom[1]) })}
            {ed.kite.ideal ? fmtCopy(c.ventoIdeal, { a: rumo(ed.kite.ideal[0]), b: rumo(ed.kite.ideal[1]) }) : ''}
          </dd>
          <dt>{c.ondulacao}</dt>
          <dd>
            {fmtCopy(c.ondulacaoTxt, {
              a: rumo(ed.surf.janela[0]),
              b: rumo(ed.surf.janela[1]),
              c: rumo(ed.surf.terral[0]),
              d: rumo(ed.surf.terral[1]),
            })}
          </dd>
            </>
          )}
          <dt>{c.modalidades[d]}</dt>
          <dd>{regraTxt(d, c, locale)}</dd>
          {melhorMare ? (
            <>
              <dt>{c.melhorMare}</dt>
              <dd>{melhorMare}</dd>
            </>
          ) : null}
          <dt>{c.agua}</dt>
          <dd>
            {agua != null ? fmtCopy(c.aguaTxt, { tipo: c.tipoAgua[ed.tipoAgua], t: Math.round(agua) }) : c.tipoAgua[ed.tipoAgua]}
          </dd>
          {atencao ? (
            <>
              <dt>{c.atencao}</dt>
              <dd>{atencao}</dd>
            </>
          ) : null}
          <dt>{c.sol}</dt>
          <dd>
            {Object.entries(sol)
              .map(([dia, s]) => `${diaCurto(c, dia)}: ${s.nascer}–${s.por}`)
              .join(' · ')}
          </dd>
        </dl>
        {ed.estimado && !ed.aguaInterior ? <p className="estimado">{fmtCopy(c.regraDefaults, { graus: ed.praiaVirada })}</p> : null}
        {extra}
      </div>
    </details>
  );
}
