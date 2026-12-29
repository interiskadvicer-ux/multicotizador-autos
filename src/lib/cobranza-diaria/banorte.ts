// Banorte: portal de agentes (Espacio Banorte), Consulta de Pólizas. Revisa
// los recibos de las pólizas de autos vigentes o vencidas hace poco; da de
// alta en Pólizas las que todavía no estaban capturadas.

import { db } from "@/lib/db";
import { mismaAseguradora } from "@/lib/conciliacion";
import type { FormaPagoPoliza } from "@/domain/admin";
import type { Recibo, ResultadoFuente, SituacionRecibo } from "@/domain/cobranza";
import {
  PortalBanorte,
  fechaBanorte,
  portalBanorteConfigurado,
  type DetallePolizaBanorte,
  type PolizaPortalBanorte,
  type ReciboPortalBanorte,
} from "@/lib/banorte/portal";
import { aplicarRecibos } from "./afirme";
import { sumarDias } from "./reporte";

const ASEGURADORA = "Banorte";
// Pólizas vencidas hace poco todavía pueden recibir pagos atrasados.
const DIAS_DESPUES_DE_VENCER = 90;
const DIAS_INICIO_ADELANTE = 60;
const CONSULTAS_SIMULTANEAS = 4;

const sinCeros = (n: string) => String(Number(n));

const SITUACION: Record<string, SituacionRecibo> = { COB: "PAGADO", ACT: "EMITIDO", CAN: "CANCELADO" };

// "1032579-1" es la póliza 1032579, módulo (renovación) 1.
export function numeroBanorte(p: Pick<PolizaPortalBanorte, "numero" | "modulo">): string {
  return `${sinCeros(p.numero)}-${Number(p.modulo) || 0}`;
}

// Acepta "1032579-1" o el número solo; con el número solo, la vigencia
// capturada distingue la renovación (si no hay vigencia, coincide cualquiera).
export function coincideNumero(
  capturado: string,
  vigenciaInicio: string | null,
  p: Pick<PolizaPortalBanorte, "numero" | "modulo" | "fechaInicioVigencia">,
): boolean {
  const grupos = capturado.match(/\d+/g) ?? [];
  const i = grupos.findIndex((g) => sinCeros(g) === sinCeros(p.numero));
  if (i < 0) return false;
  if (i + 1 < grupos.length) return Number(grupos[i + 1]) === (Number(p.modulo) || 0);
  return !vigenciaInicio || vigenciaInicio === fechaBanorte(p.fechaInicioVigencia);
}

export function enRevision(p: PolizaPortalBanorte, fechaCorte: string): boolean {
  const inicio = fechaBanorte(p.fechaInicioVigencia);
  const fin = fechaBanorte(p.fechaFinVigencia);
  return Boolean(
    inicio && fin && inicio <= sumarDias(fechaCorte, DIAS_INICIO_ADELANTE) && fin >= sumarDias(fechaCorte, -DIAS_DESPUES_DE_VENCER),
  );
}

function formaPago(desc: string): FormaPagoPoliza {
  const d = desc.toUpperCase();
  if (d.includes("MENSUAL")) return "MENSUAL";
  if (d.includes("TRIMESTRAL")) return "TRIMESTRAL";
  if (d.includes("SEMESTRAL")) return "SEMESTRAL";
  return "ANUAL";
}

// Los recibos sin importe (anulaciones, notas en ceros) no son cobros.
export function recibosDePoliza(d: Pick<DetallePolizaBanorte, "fechaFinVigencia" | "recibos">): Recibo[] {
  const recibos = (d.recibos?.recibos ?? [])
    .filter((r: ReciboPortalBanorte) => Number(r.importe) !== 0)
    .sort((a, b) => (a.fechaInicioVigencia ?? "").localeCompare(b.fechaInicioVigencia ?? ""));
  return recibos.map((r, k) => {
    const importe = Number(r.importe);
    const siguiente = recibos.slice(k + 1).find((s) => s.fechaInicioVigencia && s.fechaInicioVigencia > (r.fechaInicioVigencia ?? ""));
    return {
      idRecibo: r.numeroRecibo,
      folio: r.numeroRecibo,
      numeroEndoso: 0,
      tipoRecibo: importe < 0 ? "RD" : "REC",
      situacion: SITUACION[r.estatus.trim()] ?? "EMITIDO",
      primaTotal: importe,
      vigenciaInicio: r.fechaInicioVigencia || null,
      vigenciaFin: siguiente?.fechaInicioVigencia || d.fechaFinVigencia || null,
      fechaVencimiento: r.fechaLimitePago || null,
      fechaPago: null,
    };
  });
}

interface PolizaLocal {
  id: number;
  numero_poliza: string;
  aseguradora: string;
  estatus: string;
  vigencia_inicio: string | null;
}

function polizasLocales(): PolizaLocal[] {
  return (
    db
      .prepare("SELECT id, numero_poliza, aseguradora, estatus, vigencia_inicio FROM policies ORDER BY id")
      .all() as PolizaLocal[]
  ).filter((p) => p.aseguradora.trim() && mismaAseguradora(p.aseguradora, ASEGURADORA));
}

function darDeAlta(p: PolizaPortalBanorte, d: DetallePolizaBanorte): PolizaLocal {
  const info = db
    .prepare(
      `INSERT INTO policies
        (numero_poliza, ramo, aseguradora, asegurado, prima_neta, prima_total,
         vigencia_inicio, vigencia_fin, notas, forma_pago)
       VALUES (?, 'Autos', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      numeroBanorte(p),
      ASEGURADORA,
      (d.nombreContratante || p.nombreContratante || "").replace(/\s+/g, " ").trim(),
      Number(d.primaNeta) || 0,
      Number(d.primaTotal) || 0,
      d.fechaInicioVigencia || fechaBanorte(p.fechaInicioVigencia),
      d.fechaFinVigencia || fechaBanorte(p.fechaFinVigencia),
      `Alta automática desde el portal de Banorte (oficina ${p.numeroOficina}, forma de pago ${d.formaPago}).`,
      formaPago(d.formaPago),
    );
  return {
    id: Number(info.lastInsertRowid),
    numero_poliza: numeroBanorte(p),
    aseguradora: ASEGURADORA,
    estatus: "VIGENTE",
    vigencia_inicio: d.fechaInicioVigencia || null,
  };
}

async function enParalelo<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const res: PromiseSettledResult<R>[] = new Array(items.length);
  let siguiente = 0;
  const trabajador = async () => {
    while (siguiente < items.length) {
      const i = siguiente++;
      try {
        res[i] = { status: "fulfilled", value: await fn(items[i]) };
      } catch (reason) {
        res[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, trabajador));
  return res;
}

export async function sincronizarBanorte(fechaCorte: string): Promise<ResultadoFuente> {
  const resultado: ResultadoFuente = {
    aseguradora: ASEGURADORA,
    estado: "OK",
    mensaje: "",
    polizasRevisadas: 0,
    pagosNuevos: 0,
    cancelaciones: 0,
    errores: [],
  };
  if (!portalBanorteConfigurado()) {
    return { ...resultado, estado: "SIN_CONFIGURAR", mensaje: "Faltan el usuario y la contraseña del portal de Banorte." };
  }
  const portal = await PortalBanorte.entrar();
  const polizas = (await portal.polizasAutos()).filter((p) => enRevision(p, fechaCorte));
  const detalles = await enParalelo(polizas, CONSULTAS_SIMULTANEAS, (p) => portal.detalle(p));
  const locales = polizasLocales();
  let altas = 0;

  polizas.forEach((p, i) => {
    resultado.polizasRevisadas++;
    const numero = numeroBanorte(p);
    const det = detalles[i];
    try {
      if (det.status === "rejected") throw det.reason;
      const d = det.value;
      const recibos = recibosDePoliza(d);
      let local = locales.find((l) => coincideNumero(l.numero_poliza, l.vigencia_inicio, p));
      if (!local) {
        // Anuladas sin ningún recibo con importe: emisiones que no siguieron.
        if (!recibos.length) return;
        local = darDeAlta(p, d);
        locales.push(local);
        altas++;
      }
      const cambio = aplicarRecibos(local.id, recibos, fechaCorte, ASEGURADORA);
      resultado.pagosNuevos += cambio.pagosNuevos;
      const anulada = /^(ANULAD|CANCELAD)/.test(d.estatus.toUpperCase());
      if ((anulada || cambio.cancelada) && local.estatus !== "CANCELADA") {
        db.prepare(
          `UPDATE policies SET estatus = 'CANCELADA', fecha_cancelacion = ?, updated_at = datetime('now')
           WHERE id = ? AND estatus <> 'CANCELADA'`,
        ).run(fechaCorte, local.id);
        local.estatus = "CANCELADA";
        resultado.cancelaciones++;
      }
    } catch (err) {
      resultado.errores.push({ numeroPoliza: numero, mensaje: err instanceof Error ? err.message : String(err) });
    }
  });
  if (resultado.errores.length && resultado.errores.length === resultado.polizasRevisadas) {
    resultado.estado = "ERROR";
  }
  resultado.mensaje = `${resultado.polizasRevisadas} pólizas de autos en el portal (${altas} dadas de alta), ${resultado.pagosNuevos} pagos nuevos, ${resultado.cancelaciones} cancelaciones, ${resultado.errores.length} con error.`;
  return resultado;
}
