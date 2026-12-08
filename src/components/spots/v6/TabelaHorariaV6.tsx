'use client';

/**
 * Tabela horária sempre visível na página de spot v6 «Atlântico»:
 * - Filtrada por dia (`Hoje | Amanhã | <Dia> | 48 h`) para não criar um muro
 *   vertical de 48 linhas no telemóvel; acompanha automaticamente o dia da
 *   hora escolhida na régua (salvo quando o utilizador escolheu `48 h`).
 * - Linhas clicáveis (e operáveis por teclado) sincronizadas com a régua 48 h,
 *   Porquê e mini-mapa 3D.
 * - Colunas ordenadas pelo que mais pesa na modalidade (Surf/Bodyboard → Onda
 *   primeiro; restantes → Vento primeiro), com setas de rumo e tendência da maré.
 */
import { useMemo, useState, type CSSProperties } from 'react';
import type { AvaliacaoHora } from '@/lib/modalidades';
import type { SpotModalidadeAtiva } from '@/lib/spotV6Modalidade';
import type { HoraSpot } from '@/lib/horaSpot';
import { bandaR, diaCurto, fmtNum, horaDe, horaTxt, rumo } from '@/lib/spotVeredicto';
import { bandaVars } from '@/lib/v6Tokens';
import type { SpotPageV6Copy } from '@/lib/translations/spotPage/v6';

export interface TabelaHorariaV6Props {
  horas: readonly HoraSpot[];
  NS: readonly AvaliacaoHora[];
  i: number;
  onEscolhe: (i: number) => void;
  d: SpotModalidadeAtiva;
  aguaInterior?: boolean;
  /** «Agora» fora da cobertura: usa datas explícitas em vez de «Hoje»/«Amanhã». */
  semAgora?: boolean;
  copy: SpotPageV6Copy;
  locale: string;
}

/** Seta compacta apontando PARA ONDE o vento/ondulação desloca (SVG base aponta a Sul = 0°/N). */
function SetaRumo({ graus }: { graus: number }) {
  return (
    <svg
      className="th-seta"
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={{ transform: `rotate(${((graus % 360) + 360) % 360}deg)` }}
    >
      <path
        d="M8 2.5v11M4.5 9.8L8 13.5l3.5-3.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function TabelaHorariaV6({
  horas,
  NS,
  i,
  onEscolhe,
  d,
  aguaInterior = false,
  semAgora = false,
  copy: c,
  locale,
}: TabelaHorariaV6Props) {
  const dias = useMemo(() => {
    const vistos: string[] = [];
    for (const h of horas) {
      const k = h.t.slice(0, 10);
      if (vistos[vistos.length - 1] !== k) vistos.push(k);
    }
    return vistos;
  }, [horas]);

  const diaSel = horas[i]?.t.slice(0, 10) ?? dias[0] ?? '';
  // Derivado sincronamente de `diaSel` (sem useEffect): mudar a régua para outro
  // dia actualiza imediatamente as linhas visíveis no mesmo render.
  const [modo48h, setModo48h] = useState(false);
  const filtro = modo48h ? 'all' : diaSel;

  const rotuloDia = (isoDia: string, idx: number) => {
    if (!semAgora) {
      if (idx === 0) return c.hoje;
      if (idx === 1) return c.amanhaCap;
    }
    return `${diaCurto(c, `${isoDia}T12:00`)} ${+isoDia.slice(8, 10)}`;
  };

  const linhasVisiveis = useMemo(() => {
    const out: Array<{ h: HoraSpot; r: AvaliacaoHora; j: number }> = [];
    for (let j = 0; j < horas.length; j++) {
      if (filtro !== 'all' && horas[j].t.slice(0, 10) !== filtro) continue;
      out.push({ h: horas[j], r: NS[j], j });
    }
    return out;
  }, [horas, NS, filtro]);

  const ondaPrimeiro = !aguaInterior && (d === 'surf' || d === 'bodyboard');
  const temPressao = useMemo(() => horas.some((x) => typeof x.pressao === 'number'), [horas]);
  const nf = (x: number) => (Number.isFinite(x) ? `${fmtNum(x, locale)} m` : '–');

  return (
    <section
      className="horaria"
      id="hora-a-hora"
      aria-labelledby="horaria-t"
      data-testid="spot-tabela-horaria"
    >
      <div className="horaria-cab">
        <h2 id="horaria-t">{c.previsaoHoraria}</h2>
        <div className="horaria-abas" role="group" aria-label={c.filtrarDiaAria}>
          {dias.map((iso, idx) => (
            <button
              key={iso}
              type="button"
              data-dia-aba={iso}
              aria-pressed={filtro === iso}
              onClick={() => {
                setModo48h(false);
                if (diaSel !== iso) {
                  const primeiro = horas.findIndex((x) => x.t.slice(0, 10) === iso);
                  if (primeiro >= 0) onEscolhe(primeiro);
                }
              }}
            >
              {rotuloDia(iso, idx)}
            </button>
          ))}
          <button
            type="button"
            data-dia-aba="all"
            aria-pressed={filtro === 'all'}
            onClick={() => setModo48h(true)}
          >
            {c.todas48h}
          </button>
        </div>
      </div>

      <div
        className="tabela"
        tabIndex={0}
        aria-label={c.previsaoHoraria}
        data-modo={filtro === 'all' || semAgora ? 'all' : 'dia'}
      >
        <table>
          <thead>
            <tr>
              <th scope="col" className="th-fix">
                {c.colHora}
              </th>
              <th scope="col" className="th-fix-n">
                {c.colNota}
              </th>
              {ondaPrimeiro ? (
                <>
                  <th scope="col">{c.colOnda}</th>
                  <th scope="col">{c.colPeriodo}</th>
                  <th scope="col">{c.colDirOnda}</th>
                  <th scope="col">{c.colVento}</th>
                  <th scope="col">{c.colRajadas}</th>
                  <th scope="col">{c.colDir}</th>
                </>
              ) : (
                <>
                  <th scope="col">{c.colVento}</th>
                  <th scope="col">{c.colRajadas}</th>
                  <th scope="col">{c.colDir}</th>
                  {!aguaInterior ? (
                    <>
                      <th scope="col">{c.colOnda}</th>
                      <th scope="col">{c.colPeriodo}</th>
                    </>
                  ) : null}
                </>
              )}
              {!aguaInterior ? <th scope="col">{c.colMare}</th> : null}
              {temPressao ? <th scope="col">{c.colPressao}</th> : null}
            </tr>
          </thead>
          <tbody>
            {linhasVisiveis.map(({ h, r, j }, idx) => {
              const b = bandaR(r);
              const sel = j === i;
              const mudaDia = filtro === 'all' && idx > 0 && horaDe(h.t) === 0;
              const horaFmt =
                filtro === 'all' || semAgora
                  ? `${diaCurto(c, h.t)}, ${horaTxt(c, horaDe(h.t))}`
                  : horaTxt(c, horaDe(h.t));

              const colsVento = h.semDados?.includes('vento') ? (
                <>
                  <td data-col="vento">–</td>
                  <td data-col="rajadas">–</td>
                  <td data-col="dir">–</td>
                </>
              ) : (
                <>
                  <td data-col="vento">{h.w}</td>
                  <td data-col="rajadas">{h.g}</td>
                  <td data-col="dir">
                    <span className="th-dir">
                      <SetaRumo graus={h.wd} />
                      <span>{rumo(h.wd)}</span>
                    </span>
                  </td>
                </>
              );

              const colsOnda = h.semDados?.includes('onda') ? (
                <>
                  <td data-col="onda">–</td>
                  <td data-col="periodo">–</td>
                  {ondaPrimeiro ? <td data-col="dir-onda">–</td> : null}
                </>
              ) : (
                <>
                  <td data-col="onda">{nf(h.hs)}</td>
                  <td data-col="periodo">{h.tp} s</td>
                  {ondaPrimeiro ? (
                    <td data-col="dir-onda">
                      <span className="th-dir">
                        <SetaRumo graus={h.sd} />
                        <span>{rumo(h.sd)}</span>
                      </span>
                    </td>
                  ) : null}
                </>
              );

              return (
                <tr
                  key={`${h.t}#${j}`}
                  className={`${sel ? 'sel' : ''}${mudaDia ? ' dia' : ''}`}
                  data-hora={j}
                  onClick={() => onEscolhe(j)}
                >
                  <td className="th-fix" data-col="hora">
                    <button
                      type="button"
                      className="th-btn"
                      aria-pressed={sel}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEscolhe(j);
                      }}
                    >
                      {horaFmt}
                    </button>
                  </td>
                  <td className="n th-fix-n" data-col="nota" style={bandaVars(b) as CSSProperties}>
                    <span>{r.n == null ? '–' : r.n}</span>
                  </td>
                  {ondaPrimeiro ? (
                    <>
                      {colsOnda}
                      {colsVento}
                    </>
                  ) : (
                    <>
                      {colsVento}
                      {!aguaInterior ? colsOnda : null}
                    </>
                  )}
                  {!aguaInterior ? (
                    <td data-col="mare" className="th-mare">
                      {Number.isFinite(h.tide) ? (
                        <>
                          <span
                            className={`th-m-seta ${h.tideUp ? 'sobe' : 'desce'}`}
                            aria-label={h.tideUp ? c.mareSubir : c.mareDescer}
                          >
                            {h.tideUp ? '▲' : '▼'}
                          </span>
                          <span>{nf(h.tide)}</span>
                        </>
                      ) : (
                        '–'
                      )}
                    </td>
                  ) : null}
                  {temPressao ? (
                    <td data-col="pressao" className="th-press">
                      {typeof h.pressao === 'number' ? h.pressao : '–'}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
