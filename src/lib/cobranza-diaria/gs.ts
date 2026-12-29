// General de Seguros: portal de agentes, Consultas → Pagado. Trae los
// recibos pagados en los últimos días; los de autos se registran en sus
// pólizas, y las que todavía no estaban capturadas se dan de alta.

import { db } from "@/lib/db";
import { mismaAseguradora } from "@/lib/conciliacion";
import type { Recibo, ResultadoFuente } from "@/domain/cobranza";
import { pagosPortalGs, portalGsConfigurado, type PagoPortalGs } from "@/lib/gs/portal";
import { aplicarRecibos } from "./afirme";
import { sumarDias } from "./reporte";

const ASEGURADORA = "General de Seguros";
// Se vuelve a leer una ventana de días: los pagos ya registrados se omiten.
const DIAS_ATRAS = 45;

const sinCeros = (n: string) => String(Number(n));

// Ramos 701 a 791 del catálogo del portal: automóviles, camiones y motos.
export function esRamoAutos(ramo: string): boolean {
  const n = Number(ramo);
  return n >= 701 && n <= 791;
}

// Acepta el consecutivo ("1066") o "sucursal-ramo-póliza" ("125-206-1066").
export function coincideNumero(capturado: string, p: Pick<PagoPortalGs, "ramo" | "poliza">): boolean {
  const grupos = capturado.match(/\d+/g) ?? [];
  if (grupos.length === 0 || sinCeros(grupos[grupos.length - 1]) !== sinCeros(p.poliza)) return false;
  return grupos.length < 3 || sinCeros(grupos[grupos.length - 2]) === sinCeros(p.ramo);
}

export function reciboDePago(p: PagoPortalGs): Recibo {
  const id = `${p.endoso}-${p.recibo}`;
  return {
    idRecibo: id,
    folio: id,
    numeroEndoso: p.endoso,
    tipoRecibo: p.primaTotal < 0 ? "RD" : "REC",
    situacion: "PAGADO",
    primaTotal: p.primaTotal,
    vigenciaInicio: p.vigenciaInicio,
    vigenciaFin: p.vigenciaFin,
    fechaVencimiento: null,
    fechaPago: p.fechaPago,
  };
}

interface PolizaLocal {
  id: number;
  numero_poliza: string;
  aseguradora: string;
}

function polizasLocales(): PolizaLocal[] {
  return (
    db.prepare("SELECT id, numero_poliza, aseguradora FROM policies ORDER BY id").all() as PolizaLocal[]
  ).filter((p) => p.aseguradora.trim() && mismaAseguradora(p.aseguradora, ASEGURADORA));
}

function darDeAlta(p: PagoPortalGs): number {
  const info = db
    .prepare(
      `INSERT INTO policies
        (numero_poliza, ramo, aseguradora, asegurado, prima_neta, prima_total,
         vigencia_inicio, vigencia_fin, notas)
       VALUES (?, 'Autos', ?, ?, 0, ?, ?, ?, ?)`,
    )
    .run(
      sinCeros(p.poliza),
      ASEGURADORA,
      p.cliente.replace(/\s+/g, " ").trim(),
      p.primaTotal,
      p.vigenciaInicio,
      p.vigenciaFin,
      `Alta automática desde el portal de General de Seguros (sucursal ${p.sucursal}, ramo ${p.ramo}). ` +
        "La prima total es la del primer recibo pagado; revisa prima y forma de pago.",
    );
  return Number(info.lastInsertRowid);
}

export async function sincronizarGs(fechaCorte: string): Promise<ResultadoFuente> {
  const resultado: ResultadoFuente = {
    aseguradora: ASEGURADORA,
    estado: "OK",
    mensaje: "",
    polizasRevisadas: 0,
    pagosNuevos: 0,
    cancelaciones: 0,
    errores: [],
  };
  if (!portalGsConfigurado()) {
    return {
      ...resultado,
      estado: "SIN_CONFIGURAR",
      mensaje: "Faltan el usuario y la contraseña del portal de General de Seguros.",
    };
  }
  const pagos = (await pagosPortalGs(sumarDias(fechaCorte, -DIAS_ATRAS), fechaCorte)).filter((p) =>
    esRamoAutos(p.ramo),
  );
  const porPoliza = new Map<string, PagoPortalGs[]>();
  for (const p of pagos) {
    const clave = `${p.ramo}-${sinCeros(p.poliza)}`;
    porPoliza.set(clave, [...(porPoliza.get(clave) ?? []), p]);
  }
  const locales = polizasLocales();
  let altas = 0;

  for (const [clave, propios] of Array.from(porPoliza.entries())) {
    resultado.polizasRevisadas++;
    try {
      let local = locales.find((l) => coincideNumero(l.numero_poliza, propios[0]));
      if (!local) {
        const cargo = propios.find((p) => p.primaTotal > 0);
        if (!cargo) continue;
        local = { id: darDeAlta(cargo), numero_poliza: sinCeros(cargo.poliza), aseguradora: ASEGURADORA };
        locales.push(local);
        altas++;
      }
      const cambio = aplicarRecibos(local.id, propios.map(reciboDePago), fechaCorte, ASEGURADORA);
      resultado.pagosNuevos += cambio.pagosNuevos;
    } catch (err) {
      resultado.errores.push({ numeroPoliza: clave, mensaje: err instanceof Error ? err.message : String(err) });
    }
  }
  resultado.mensaje = `${pagos.length} recibos de autos pagados en ${DIAS_ATRAS} días, ${resultado.polizasRevisadas} pólizas (${altas} dadas de alta), ${resultado.pagosNuevos} pagos nuevos, ${resultado.errores.length} con error.`;
  return resultado;
}
