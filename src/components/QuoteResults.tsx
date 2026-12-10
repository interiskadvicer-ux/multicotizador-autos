"use client";

import { useState } from "react";
import {
  TIPO_VALOR_LABEL,
  montoTipoValor,
  tipoValorDe,
  OPCIONES_DEDUCIBLE_DM,
  OPCIONES_DEDUCIBLE_RT,
  OPCIONES_GM,
  OPCIONES_RC,
  type CoberturaOpcional,
  type CoberturasPersonalizadas,
  type CotizacionRequest,
  type CotizacionResultado,
  type Paquete,
} from "@/domain/types";
import { ASEGURADORAS } from "@/insurers/registry";
import { formatMXN } from "@/lib/format";
import { generarPdfCotizacion } from "@/lib/pdf";
import EmisionHdi from "./EmisionHdi";
import { emisionHabilitada } from "@/lib/hdi/config";

interface Props {
  resultados: CotizacionResultado[];
  request: CotizacionRequest | null;
  descuentos: Record<string, number>;
  recotizando: string | null;
  onRecotizar: (aseguradoraId: string, descuento: number) => void;
  coberturas: CoberturasPersonalizadas;
  recotizandoTodo: boolean;
  onCoberturas: (coberturas: CoberturasPersonalizadas) => void;
  onAdicionales?: (aseguradoraId: string, ids: string[]) => void;
  // Si es false, el descuento se muestra fijo (agentes usan el estándar).
  puedeDescontar?: boolean;
  elegida?: Celda | null;
  onElegir?: (celda: Celda) => void;
}

const COLUMNAS: { paquete: Paquete; label: string; nota?: string }[] = [
  { paquete: "AMPLIA_PLUS", label: "Amplia Plus", nota: "Paquete más alto" },
  { paquete: "AMPLIA", label: "Amplia" },
  { paquete: "LIMITADA", label: "Limitada" },
  { paquete: "RC", label: "Básica" },
];

interface Celda {
  aseguradoraId: string;
  paquete: Paquete;
}

export default function QuoteResults({
  resultados,
  request,
  descuentos,
  recotizando,
  onRecotizar,
  coberturas,
  recotizandoTodo,
  onCoberturas,
  onAdicionales,
  puedeDescontar = true,
  elegida = null,
  onElegir,
}: Props) {
  const [detalle, setDetalle] = useState<Celda | null>(null);
  const [paquetesPdf, setPaquetesPdf] = useState<Paquete[]>(
    COLUMNAS.map((c) => c.paquete),
  );
  // Aseguradoras que el agente quitó del PDF (las nuevas entran marcadas).
  const [excluidasPdf, setExcluidasPdf] = useState<string[]>([]);

  const porCelda = new Map<string, CotizacionResultado>();
  for (const r of resultados)
    porCelda.set(`${r.aseguradoraId}|${r.paquete}`, r);
  const celda = (id: string, p: Paquete) => porCelda.get(`${id}|${p}`);

  const mejorPorPaquete: Partial<Record<Paquete, number>> = {};
  for (const col of COLUMNAS) {
    const primas = resultados
      .filter((r) => r.paquete === col.paquete && r.status === "success")
      .map((r) => r.prima?.primaTotal ?? Infinity);
    if (primas.length) mejorPorPaquete[col.paquete] = Math.min(...primas);
  }

  // Aseguradoras en el orden de la mejor prima Amplia (las sin respuesta al
  // final), para que la comparativa quede ordenada de menor a mayor.
  const filas = [...ASEGURADORAS].sort((a, b) => {
    const pa = celda(a.id, "AMPLIA")?.prima?.primaTotal ?? Infinity;
    const pb = celda(b.id, "AMPLIA")?.prima?.primaTotal ?? Infinity;
    return pa - pb;
  });

  const exitosas = resultados.filter((r) => r.status === "success");
  const columnasConPrima = COLUMNAS.filter((c) =>
    exitosas.some((r) => r.paquete === c.paquete),
  );
  const paquetesElegidosPdf = columnasConPrima
    .map((c) => c.paquete)
    .filter((p) => paquetesPdf.includes(p));
  const aseguradorasConPrima = filas.filter((a) =>
    exitosas.some((r) => r.aseguradoraId === a.id),
  );
  const resultadosPdf = resultados.filter(
    (r) => !excluidasPdf.includes(r.aseguradoraId),
  );
  const sinAseguradorasPdf = !resultadosPdf.some(
    (r) => r.status === "success" && paquetesElegidosPdf.includes(r.paquete),
  );
  const seleccionado = detalle
    ? celda(detalle.aseguradoraId, detalle.paquete)
    : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-800">
            Comparativa de cotizaciones
          </h2>
          <span className="text-sm text-slate-500">
            Prima total anual por paquete. Toca una prima para ver el detalle.
            {request && (
              <>
                {" "}Cotizado a {TIPO_VALOR_LABEL[tipoValorDe(request.vehiculo)].toLowerCase()}
                {montoTipoValor(request.vehiculo)
                  ? ` de ${formatMXN(montoTipoValor(request.vehiculo))}`
                  : ""}
                .
              </>
            )}
          </span>
        </div>
        {request && exitosas.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-700">
              <legend className="sr-only">Coberturas en el PDF</legend>
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                En el PDF:
              </span>
              {columnasConPrima.map((c) => (
                <label key={c.paquete} className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-slate-300 text-sky-600"
                    checked={paquetesPdf.includes(c.paquete)}
                    onChange={(e) =>
                      setPaquetesPdf((actual) =>
                        e.target.checked
                          ? [...actual, c.paquete]
                          : actual.filter((p) => p !== c.paquete),
                      )
                    }
                  />
                  {c.label}
                </label>
              ))}
            </fieldset>
            <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-700">
              <legend className="sr-only">Aseguradoras en el PDF</legend>
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Aseguradoras:
              </span>
              {aseguradorasConPrima.map((a) => (
                <label key={a.id} className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-slate-300 text-sky-600"
                    checked={!excluidasPdf.includes(a.id)}
                    onChange={(e) =>
                      setExcluidasPdf((actual) =>
                        e.target.checked
                          ? actual.filter((id) => id !== a.id)
                          : [...actual, a.id],
                      )
                    }
                  />
                  {a.nombre}
                </label>
              ))}
            </fieldset>
            <button
              type="button"
              disabled={paquetesElegidosPdf.length === 0 || sinAseguradorasPdf}
              title={
                paquetesElegidosPdf.length === 0
                  ? "Elige al menos una cobertura para el PDF."
                  : sinAseguradorasPdf
                    ? "Elige al menos una aseguradora con prima para el PDF."
                    : undefined
              }
              onClick={() =>
                void generarPdfCotizacion(request, resultadosPdf, paquetesElegidosPdf)
              }
              className="inline-flex items-center gap-2 rounded-xl border border-sky-600 bg-white px-4 py-2 text-sm font-semibold text-sky-700 shadow-sm transition hover:bg-sky-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Descargar PDF para el cliente
            </button>
          </div>
        )}
      </div>

      <ControlesCoberturas
        coberturas={coberturas}
        ocupado={recotizandoTodo || recotizando !== null}
        onChange={onCoberturas}
      />

      <div
        className={`overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm ${
          recotizandoTodo ? "opacity-60" : ""
        }`}
      >
        <table className="w-full min-w-[860px] table-fixed text-sm">
          <thead>
            <tr className="bg-slate-900 text-white">
              <th className="w-[28%] px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide">
                Aseguradora
              </th>
              <th className="w-[16%] px-3 py-3 text-left text-xs font-semibold uppercase tracking-wide">
                Descuento
              </th>
              {COLUMNAS.map((c) => (
                <th
                  key={c.paquete}
                  className="px-3 py-3 text-center text-sm font-semibold"
                >
                  {c.label}
                  {c.nota && (
                    <span className="block text-[10px] font-normal text-slate-300">
                      {c.nota}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filas.map((a) => {
              const ocupado = recotizando === a.id;
              const abiertaEnFila = detalle?.aseguradoraId === a.id;
              return (
                <FilaAseguradora
                  key={a.id}
                  id={a.id}
                  nombre={a.nombre}
                  descuento={descuentos[a.id] ?? a.descuentoDefault}
                  ocupado={ocupado}
                  onRecotizar={(d) => onRecotizar(a.id, d)}
                  puedeDescontar={puedeDescontar}
                  celdas={COLUMNAS.map((c) => {
                    const r = celda(a.id, c.paquete);
                    return {
                      paquete: c.paquete,
                      resultado: r,
                      esMejor:
                        r?.status === "success" &&
                        r.prima?.primaTotal === mejorPorPaquete[c.paquete],
                      activa: abiertaEnFila && detalle?.paquete === c.paquete,
                    };
                  })}
                  onCelda={(p) =>
                    setDetalle((d) =>
                      d?.aseguradoraId === a.id && d.paquete === p
                        ? null
                        : { aseguradoraId: a.id, paquete: p },
                    )
                  }
                  detalle={
                    abiertaEnFila && seleccionado ? (
                      <div className="space-y-3">
                        {onElegir && seleccionado.status === "success" && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-white p-3">
                            <span className="text-sm text-slate-700">
                              {elegida?.aseguradoraId === seleccionado.aseguradoraId &&
                              elegida?.paquete === seleccionado.paquete
                                ? "Esta es la opción elegida."
                                : `¿Continuar con ${seleccionado.aseguradora} · ${COLUMNAS.find((c) => c.paquete === seleccionado.paquete)?.label ?? seleccionado.paquete}?`}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                onElegir({
                                  aseguradoraId: seleccionado.aseguradoraId,
                                  paquete: seleccionado.paquete,
                                })
                              }
                              className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-sky-700"
                            >
                              Elegir esta opción y continuar
                            </button>
                          </div>
                        )}
                        <Detalle
                          resultado={seleccionado}
                          request={request ? { ...request, descuentos } : null}
                          ocupado={ocupado || recotizandoTodo}
                          onAdicionales={
                            onAdicionales
                              ? (ids) => onAdicionales(a.id, ids)
                              : undefined
                          }
                        />
                      </div>
                    ) : null
                  }
                />
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const SELECTORES: {
  clave: keyof CoberturasPersonalizadas;
  label: string;
  opciones: readonly number[];
  formato: (v: number) => string;
}[] = [
  {
    clave: "responsabilidadCivil",
    label: "Responsabilidad Civil",
    opciones: OPCIONES_RC,
    formato: formatMXN,
  },
  {
    clave: "gastosMedicos",
    label: "Gastos médicos ocupantes",
    opciones: OPCIONES_GM,
    formato: formatMXN,
  },
  {
    clave: "deducibleDanosMateriales",
    label: "Deducible daños materiales",
    opciones: OPCIONES_DEDUCIBLE_DM,
    formato: (v) => `${v}%`,
  },
  {
    clave: "deducibleRoboTotal",
    label: "Deducible robo total",
    opciones: OPCIONES_DEDUCIBLE_RT,
    formato: (v) => `${v}%`,
  },
];

// Selectores de sumas aseguradas y deducibles. Cualquier cambio recotiza las
// 8 aseguradoras con los valores elegidos; "Según plan" deja el valor por
// defecto de cada aseguradora.
function ControlesCoberturas({
  coberturas,
  ocupado,
  onChange,
}: {
  coberturas: CoberturasPersonalizadas;
  ocupado: boolean;
  onChange: (c: CoberturasPersonalizadas) => void;
}) {
  const personalizado = Object.keys(coberturas).length > 0;
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-800">
          Sumas aseguradas y deducibles
        </h3>
        <div className="flex items-center gap-3 text-xs text-slate-500">
          {ocupado ? (
            <span className="inline-flex items-center gap-2">
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" />
              Recotizando las {ASEGURADORAS.length} aseguradoras…
            </span>
          ) : (
            "Al cambiar un valor se recotizan todas las aseguradoras."
          )}
          {personalizado && !ocupado && (
            <button
              type="button"
              onClick={() => onChange({})}
              className="font-semibold text-sky-700 hover:underline"
            >
              Restablecer
            </button>
          )}
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {SELECTORES.map((s) => {
          const actual = coberturas[s.clave];
          return (
            <label key={s.clave} className="block text-xs text-slate-600">
              <span className="mb-1 block font-medium">{s.label}</span>
              <select
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 shadow-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-200 disabled:bg-slate-50"
                value={actual === undefined ? "" : String(actual)}
                disabled={ocupado}
                onChange={(e) => {
                  const next = { ...coberturas };
                  if (e.target.value === "") delete next[s.clave];
                  else next[s.clave] = Number(e.target.value);
                  onChange(next);
                }}
                aria-label={s.label}
              >
                <option value="">Según plan</option>
                {s.opciones.map((o) => (
                  <option key={o} value={o}>
                    {s.formato(o)}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
    </div>
  );
}

function FilaAseguradora({
  nombre,
  descuento,
  ocupado,
  onRecotizar,
  celdas,
  onCelda,
  detalle,
  puedeDescontar,
}: {
  id: string;
  nombre: string;
  descuento: number;
  ocupado: boolean;
  onRecotizar: (descuento: number) => void;
  puedeDescontar: boolean;
  celdas: {
    paquete: Paquete;
    resultado?: CotizacionResultado;
    esMejor: boolean;
    activa: boolean;
  }[];
  onCelda: (paquete: Paquete) => void;
  detalle: React.ReactNode;
}) {
  const [editando, setEditando] = useState(String(descuento));
  const [enfocado, setEnfocado] = useState(false);
  const valor = enfocado ? editando : String(descuento);

  function confirmar() {
    setEnfocado(false);
    const n = Math.min(Math.max(Number(editando) || 0, 0), 100);
    if (n !== descuento) onRecotizar(n);
  }

  const esReal = celdas.some((c) => c.resultado?.origen === "real");
  const conAjustes = celdas.some((c) => c.resultado?.ajustes?.length);
  const sinRespuesta = celdas.every(
    (c) => !c.resultado || c.resultado.status !== "success" || !c.resultado.prima,
  )
    ? celdas.find((c) => c.resultado?.error && !c.resultado.noOfrecido)?.resultado
        ?.error
    : undefined;

  return (
    <>
      <tr className={ocupado ? "opacity-60" : undefined}>
        <td className="px-4 py-3">
          <div className="font-semibold text-slate-800">{nombre}</div>
          {esReal && (
            <span className="mt-1 inline-block rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold uppercase text-indigo-700">
              Prima real
            </span>
          )}
          {conAjustes && (
            <span
              className="mt-1 ml-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-700"
              title="La aseguradora no admite exactamente alguna cobertura solicitada; ver detalle."
            >
              Cobertura ajustada
            </span>
          )}
          {sinRespuesta && (
            <p className="mt-1 max-w-xs text-xs text-rose-600">{sinRespuesta}</p>
          )}
        </td>
        <td className="px-3 py-3">
          {!puedeDescontar ? (
            <span className="text-xs text-slate-500">Estándar</span>
          ) : (
          <div className="relative w-24">
            <input
              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 pr-6 text-sm text-slate-900 shadow-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-200"
              value={valor}
              inputMode="numeric"
              disabled={ocupado}
              onFocus={() => {
                setEditando(String(descuento));
                setEnfocado(true);
              }}
              onChange={(e) =>
                setEditando(e.target.value.replace(/[^0-9]/g, "").slice(0, 3))
              }
              onBlur={confirmar}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              aria-label={`Descuento ${nombre}`}
            />
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">
              %
            </span>
          </div>
          )}
          {ocupado && (
            <span className="mt-1 block text-[10px] text-slate-500">
              Recotizando…
            </span>
          )}
        </td>
        {celdas.map((c) => (
          <td key={c.paquete} className="px-2 py-2 text-center">
            <CeldaPrima
              resultado={c.resultado}
              esMejor={c.esMejor}
              activa={c.activa}
              onClick={() => onCelda(c.paquete)}
            />
          </td>
        ))}
      </tr>
      {detalle && (
        <tr className="bg-slate-50">
          <td colSpan={2 + celdas.length} className="px-4 py-4">
            {detalle}
          </td>
        </tr>
      )}
    </>
  );
}

function CeldaPrima({
  resultado,
  esMejor,
  activa,
  onClick,
}: {
  resultado?: CotizacionResultado;
  esMejor: boolean;
  activa: boolean;
  onClick: () => void;
}) {
  if (!resultado) {
    return <span className="text-xs text-slate-400">—</span>;
  }
  if (resultado.noOfrecido) {
    return (
      <span className="text-xs text-slate-400" title={resultado.error}>
        No disponible
      </span>
    );
  }
  if (resultado.status !== "success" || !resultado.prima) {
    return (
      <span
        className="inline-flex items-center gap-1 text-xs font-medium text-slate-500"
        title={resultado.error}
      >
        No disponible <span className="font-bold text-rose-500">!</span>
      </span>
    );
  }
  const desc = resultado.prima.descuentoPorcentaje;
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full rounded-lg px-2 py-2 text-lg font-bold transition ${
        activa
          ? "bg-sky-600 text-white"
          : esMejor
            ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
            : "text-sky-700 hover:bg-sky-50"
      }`}
      title="Ver detalle"
    >
      {formatMXN(resultado.prima.primaTotal)}
      {desc > 0 && (
        <span
          className={`block text-[10px] font-medium ${
            activa ? "text-sky-100" : "text-slate-400"
          }`}
        >
          {desc}% desc. aplicado
        </span>
      )}
      {resultado.noCotizacion && (
        <span
          className={`block text-[10px] font-medium ${
            activa ? "text-sky-100" : "text-slate-500"
          }`}
        >
          Folio {resultado.noCotizacion}
        </span>
      )}
    </button>
  );
}

function Detalle({
  resultado,
  request,
  ocupado = false,
  onAdicionales,
}: {
  resultado: CotizacionResultado;
  request: CotizacionRequest | null;
  ocupado?: boolean;
  onAdicionales?: (ids: string[]) => void;
}) {
  const [emitiendo, setEmitiendo] = useState(false);
  const prima = resultado.prima;
  const label = COLUMNAS.find((c) => c.paquete === resultado.paquete)?.label;
  const emiteHdi =
    resultado.aseguradoraId === "hdi" &&
    emisionHabilitada() &&
    resultado.origen === "real" &&
    resultado.status === "success" &&
    request !== null;
  if (emitiendo && emiteHdi) {
    return (
      <EmisionHdi
        request={request}
        resultado={resultado}
        onCerrar={() => setEmitiendo(false)}
      />
    );
  }
  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-[260px_1fr]">
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          {resultado.aseguradora} · {label}
        </h4>
        {prima && (
          <dl className="mt-2 space-y-1 text-xs text-slate-600">
            {prima.descuentoPorcentaje > 0 && (
              <>
                <Row
                  label="Prima neta (sin desc.)"
                  value={formatMXN(prima.primaNetaSinDescuento)}
                />
                <div className="flex justify-between text-emerald-600">
                  <dt>Descuento ({prima.descuentoPorcentaje}%)</dt>
                  <dd className="font-medium">
                    −{formatMXN(prima.descuentoMonto)}
                  </dd>
                </div>
              </>
            )}
            <Row label="Prima neta" value={formatMXN(prima.primaNeta)} />
            {prima.recargoPagoFraccionado > 0 && (
              <Row
                label="Recargo pago fraccionado"
                value={formatMXN(prima.recargoPagoFraccionado)}
              />
            )}
            <Row label="Derechos de póliza" value={formatMXN(prima.derechos)} />
            <Row label="IVA" value={formatMXN(prima.iva)} />
            <div className="flex justify-between border-t border-slate-200 pt-1 text-sm">
              <dt className="font-semibold text-slate-800">Prima total</dt>
              <dd className="font-bold text-slate-900">
                {formatMXN(prima.primaTotal)}
              </dd>
            </div>
          </dl>
        )}
        {resultado.ajustes?.length ? (
          <ul className="mt-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">
            {resultado.ajustes.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        ) : null}
        <p className="mt-3 text-[10px] text-slate-400">
          {resultado.origen === "real"
            ? "Prima devuelta por el web service de la aseguradora."
            : "Prima estimada (simulada); la aseguradora aún no está conectada."}
          {resultado.noCotizacion &&
            ` No. cotización ${resultado.noCotizacion}.`}
          {resultado.tiempoRespuestaMs != null &&
            ` Respuesta en ${resultado.tiempoRespuestaMs} ms.`}
        </p>
        {emiteHdi && (
          <button
            type="button"
            onClick={() => setEmitiendo(true)}
            className="mt-3 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
          >
            Emitir y pagar con HDI
          </button>
        )}
      </div>
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Coberturas
        </h4>
        <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
          {resultado.coberturas.map((c) => (
            <li key={c.nombre} className="text-xs">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={
                    c.incluida
                      ? "text-slate-700"
                      : "text-slate-400 line-through"
                  }
                >
                  {c.nombre}
                </span>
                <span className="shrink-0 text-slate-500">
                  {c.incluida ? (c.sumaAsegurada ?? "Incluida") : "No incluida"}
                </span>
              </div>
              {c.incluida && c.deducible && c.deducible !== "N/A" && (
                <div className="text-[10px] text-slate-400">
                  Deducible: {c.deducible}
                </div>
              )}
            </li>
          ))}
        </ul>
        {resultado.opcionales?.length ? (
          <Adicionales
            opcionales={resultado.opcionales}
            ocupado={ocupado}
            onChange={onAdicionales}
          />
        ) : null}
      </div>
    </div>
  );
}

function Adicionales({
  opcionales,
  ocupado,
  onChange,
}: {
  opcionales: CoberturaOpcional[];
  ocupado: boolean;
  onChange?: (ids: string[]) => void;
}) {
  const contratadas = opcionales.filter((o) => o.contratada).map((o) => o.id);
  const [abierto, setAbierto] = useState(contratadas.length > 0);
  return (
    <div className="mt-4 rounded-lg border border-slate-200 bg-white p-3">
      <button
        type="button"
        onClick={() => setAbierto((v) => !v)}
        className="flex w-full items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500"
      >
        <span>
          Coberturas adicionales
          {contratadas.length > 0 && ` (${contratadas.length} agregadas)`}
        </span>
        <span>{abierto ? "▲" : "▼"}</span>
      </button>
      {abierto && (
        <>
          <p className="mt-1 text-[10px] text-slate-400">
            Opcionales que da la aseguradora para esta Amplia. Al palomear o
            quitar una se recotiza solo esta aseguradora.
            {ocupado && " Recotizando…"}
          </p>
          <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
            {opcionales.map((o) => (
              <li key={o.id}>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={o.contratada}
                    disabled={ocupado || !onChange}
                    onChange={() =>
                      onChange?.(
                        o.contratada
                          ? contratadas.filter((id) => id !== o.id)
                          : [...contratadas, o.id],
                      )
                    }
                  />
                  {o.nombre}
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <dt>{label}</dt>
      <dd className="font-medium text-slate-700">{value}</dd>
    </div>
  );
}
