// GNP: consulta de recibos por póliza (servicio recibofiscal). El recibo
// fiscal (TIPO_DOCUMENTO=R) es el CFDI del último pago; el aviso de cobro
// (TIPO_DOCUMENTO=A) es el último recibo emitido. Si el aviso no coincide
// con el recibo pagado, queda como pendiente con los datos de su PDF.

import { db } from "@/lib/db";
import { mismaAseguradora } from "@/lib/conciliacion";
import type { FormaPagoPoliza } from "@/domain/admin";
import type { Recibo, ResultadoFuente } from "@/domain/cobranza";
import { aplicarRecibos } from "./afirme";

const ASEGURADORA = "GNP";
const DIAS_DESPUES_DE_VENCER = 90;

const config = () => ({
  url:
    (process.env.GNP_BASE_URL || "https://api.service.gnp.com.mx/autos/wsp").replace(/\/+$/, "") +
    "/recibofiscal/recibofiscal/recibofiscal",
  usuario: process.env.GNP_WS_USER || "",
  password: process.env.GNP_WS_PASS || "",
  intermediario: process.env.GNP_INTERMEDIARIO || "0022033001",
  timeoutMs: Number(process.env.GNP_TIMEOUT_MS) || 60_000,
});

const sinCeros = (n: string) => n.replace(/\D/g, "").replace(/^0+/, "");
const numeroPoliza = (n: string) => sinCeros(n).padStart(14, "0");
const numeroRecibo = (n: string) => sinCeros(n).padStart(12, "0");
const redondear = (n: number) => Math.round(n * 100) / 100;

const escapar = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const desescapar = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

interface DocumentoGnp {
  id: string;
  xml?: string;
  binario?: string;
}

async function consultar(poliza: string, tipo: "R" | "A"): Promise<DocumentoGnp[]> {
  const c = config();
  const body =
    `<SOLICITUD><USUARIO>${escapar(c.usuario)}</USUARIO><PASSWORD>${escapar(c.password)}</PASSWORD>` +
    `<TIPO_DOCUMENTO>${tipo}</TIPO_DOCUMENTO><FORMATO>X</FORMATO>` +
    `<POLIZA>${numeroPoliza(poliza)}</POLIZA><INTERMEDIARIO>${escapar(c.intermediario)}</INTERMEDIARIO></SOLICITUD>`;
  const res = await fetch(c.url, {
    method: "POST",
    headers: { "Content-Type": "application/xml" },
    body,
    signal: AbortSignal.timeout(c.timeoutMs),
  });
  const texto = await res.text();
  const error = texto.match(/<(?:ERROR|MENSAJE|DESCRIPCION)[^>]*>([\s\S]*?)<\//)?.[1];
  if (!res.ok || (error && !texto.includes("<DOCUMENTO>"))) {
    let mensaje = error?.trim();
    if (!mensaje) {
      try {
        const j = JSON.parse(texto) as Record<string, unknown>;
        mensaje = String(j.message ?? j.mensaje ?? j.error ?? "");
      } catch {
        mensaje = texto.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
      }
    }
    throw new Error(`GNP (${tipo === "R" ? "recibo fiscal" : "aviso de cobro"}): ${mensaje || `HTTP ${res.status}`}`);
  }
  return Array.from(texto.matchAll(/<DOCUMENTO>([\s\S]*?)<\/DOCUMENTO>/g)).map((m) => ({
    id: m[1].match(/<ID_DOCUMENTO>([^<]*)</)?.[1]?.trim() ?? "",
    xml: m[1].match(/<XML>([\s\S]*?)<\/XML>/)?.[1],
    binario: m[1].match(/<CADENA_BINARIA>([^<]*)</)?.[1]?.trim(),
  }));
}

const atributo = (xml: string, nombre: string) =>
  xml.match(new RegExp(`\\s${nombre}="([^"]*)"`))?.[1] ?? "";
const fecha = (s: string) => (/^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

const FORMA_POR_PARCIALIDADES: Record<number, FormaPagoPoliza> = {
  1: "ANUAL",
  2: "SEMESTRAL",
  4: "TRIMESTRAL",
  12: "MENSUAL",
};

export interface PagoGnp {
  recibo: Recibo;
  poliza: string;
  contratante: string;
  vigenciaInicio: string | null;
  vigenciaFin: string | null;
  parcialidades: number;
  primaNetaRecibo: number;
}

// CFDI de complemento de pago (pago20) con la addenda de GNP.
function pagoDesdeCfdi(doc: DocumentoGnp): PagoGnp | null {
  if (!doc.xml) return null;
  const xml = desescapar(doc.xml);
  const addenda = xml.match(/<Add:InfoAdicionalFacturas[^>]*>/)?.[0] ?? "";
  const pago = xml.match(/<pago20:Pago\s[^>]*>/)?.[0] ?? "";
  const docto = xml.match(/<pago20:DoctoRelacionado\s[^>]*>/)?.[0] ?? "";
  const totales = xml.match(/<pago20:Totales\s[^>]*>/)?.[0] ?? "";
  const numRecibo = atributo(addenda, "NumRecibo") || doc.id;
  if (!numRecibo || !pago) return null;
  const monto = Number(atributo(docto, "ImpPagado") || atributo(pago, "Monto")) || 0;
  return {
    poliza: numeroPoliza(atributo(addenda, "NumPoliza")),
    contratante: atributo(addenda, "NombreReceptor").replace(/\s+/g, " ").trim(),
    vigenciaInicio: fecha(atributo(addenda, "VigenciaDeLaPolizaInicio")),
    vigenciaFin: fecha(atributo(addenda, "VigenciaDeLaPolizaFin")),
    parcialidades: Number(atributo(addenda, "TotalParcialidades")) || 1,
    primaNetaRecibo: Number(atributo(totales, "TotalTrasladosBaseIVA16")) || 0,
    recibo: {
      idRecibo: numeroRecibo(numRecibo),
      folio: sinCeros(numRecibo),
      numeroEndoso: Number(atributo(addenda, "VersionPoliza")) || 0,
      tipoRecibo: "REC",
      situacion: "PAGADO",
      primaTotal: monto,
      vigenciaInicio: fecha(atributo(addenda, "PeriodoCoaseguroVigenciaDesde")),
      vigenciaFin: fecha(atributo(addenda, "PeriodoCoaseguroVigenciaHasta")),
      fechaVencimiento: null,
      fechaPago: fecha(atributo(pago, "FechaPago")),
    },
  };
}

interface TextoPdf {
  s: string;
  x: number;
  y: number;
}

async function textoPdf(datos: Buffer): Promise<TextoPdf[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(datos),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;
  try {
    const pagina = await doc.getPage(1);
    const contenido = await pagina.getTextContent();
    return (contenido.items as { str?: string; transform: number[] }[])
      .map((i) => ({ s: (i.str ?? "").replace(/\s+/g, " ").trim(), x: i.transform[4], y: i.transform[5] }))
      .filter((i) => i.s);
  } finally {
    await doc.destroy();
  }
}

// Valores a la derecha de una etiqueta, en el mismo renglón. La primera
// página trae tres copias del aviso; se usa la de más arriba (original).
function valores(items: TextoPdf[], etiqueta: RegExp): string[] {
  const e = items.filter((i) => etiqueta.test(i.s)).sort((a, b) => b.y - a.y)[0];
  if (!e) return [];
  return items
    .filter((i) => i !== e && i.x > e.x && Math.abs(i.y - e.y) <= 6)
    .sort((a, b) => a.x - b.x)
    .map((i) => i.s);
}

const importe = (s: string | undefined) => (s ? Number(s.replace(/,/g, "")) : NaN);
const fechaDma = (v: string[]) => {
  const [d, m, a] = v.filter((x) => /^\d+$/.test(x));
  return d && m && a?.length === 4 ? `${a}-${m.padStart(2, "0")}-${d.padStart(2, "0")}` : null;
};

// Aviso de cobro en PDF: número de recibo, periodo e importe total.
async function avisoPendiente(doc: DocumentoGnp): Promise<Recibo | null> {
  if (!doc.binario) return null;
  const items = await textoPdf(Buffer.from(doc.binario, "base64"));
  const id = valores(items, /^No\.$/).find((v) => /^\d{9,12}$/.test(v)) || doc.id;
  const total = importe(valores(items, /^I\s?mporte Total$/).find((v) => /^[\d,]+\.\d{2}$/.test(v)));
  if (!id || !(total > 0)) {
    throw new Error(`GNP: no se pudo leer el importe del aviso de cobro ${doc.id}.`);
  }
  return {
    idRecibo: numeroRecibo(id),
    folio: sinCeros(id),
    numeroEndoso: Number(valores(items, /^Versión$/)[0]) || 0,
    tipoRecibo: "REC",
    situacion: "EMITIDO",
    primaTotal: total,
    vigenciaInicio: fechaDma(valores(items, /^Desde el:$/)),
    vigenciaFin: fechaDma(valores(items, /^Hasta el:$/)),
    fechaVencimiento: null,
    fechaPago: null,
  };
}

export interface RecibosGnp {
  recibos: Recibo[];
  ultimoPago: PagoGnp | null;
}

export async function recibosPolizaGnp(poliza: string): Promise<RecibosGnp> {
  const [fiscales, avisos] = await Promise.allSettled([consultar(poliza, "R"), consultar(poliza, "A")]);
  if (avisos.status === "rejected") throw avisos.reason;
  // Sin recibo fiscal no se sabe si el aviso ya se pagó; solo "no encontrada"
  // significa que la póliza todavía no tiene pagos.
  if (fiscales.status === "rejected" && !/no se encontr/i.test(String(fiscales.reason))) throw fiscales.reason;
  const pagos = (fiscales.status === "fulfilled" ? fiscales.value : [])
    .map(pagoDesdeCfdi)
    .filter((p): p is PagoGnp => p !== null);
  const recibos: Recibo[] = pagos.map((p) => p.recibo);
  const pagados = new Set(recibos.map((r) => r.idRecibo));
  for (const aviso of avisos.value) {
    if (aviso.id && pagados.has(numeroRecibo(aviso.id))) continue;
    const pendiente = await avisoPendiente(aviso);
    if (pendiente && !pagados.has(pendiente.idRecibo)) recibos.push(pendiente);
  }
  return { recibos, ultimoPago: pagos[pagos.length - 1] ?? null };
}

interface PolizaGnp {
  id: number;
  numero_poliza: string;
  aseguradora: string;
}

const polizasGnp = (): PolizaGnp[] =>
  (db.prepare("SELECT id, numero_poliza, aseguradora FROM policies ORDER BY id").all() as PolizaGnp[]).filter(
    (p) => p.aseguradora.trim() && mismaAseguradora(p.aseguradora, ASEGURADORA),
  );

function polizasPorRevisar(fechaCorte: string): PolizaGnp[] {
  const ids = new Set(
    (
      db
        .prepare(
          `SELECT id FROM policies WHERE estatus <> 'CANCELADA' AND vigencia_fin >= date(?, ?)`,
        )
        .all(fechaCorte, `-${DIAS_DESPUES_DE_VENCER} days`) as { id: number }[]
    ).map((r) => r.id),
  );
  return polizasGnp().filter((p) => ids.has(p.id));
}

// Un aviso de cobro no regresa a pendiente un recibo que ya consta pagado.
function sinDegradarPagados(polizaId: number, recibos: Recibo[]): Recibo[] {
  const pagados = new Set(
    (
      db
        .prepare("SELECT id_recibo FROM policy_receipts WHERE poliza_id = ? AND situacion = 'PAGADO'")
        .all(polizaId) as { id_recibo: string }[]
    ).map((r) => numeroRecibo(r.id_recibo)),
  );
  return recibos.filter((r) => r.situacion !== "EMITIDO" || !pagados.has(r.idRecibo));
}

const configurado = () => Boolean(config().usuario && config().password);

// Da de alta en Pólizas las pólizas de autos de GNP indicadas que todavía no
// estaban capturadas, con los datos de su último recibo pagado, y aplica sus
// recibos. Las que GNP no tiene pagadas se reportan para capturarlas a mano.
export async function altaPolizasGnp(
  numeros: string[],
  fechaCorte: string,
): Promise<{ altas: string[]; existentes: string[]; errores: { numeroPoliza: string; mensaje: string }[] }> {
  const altas: string[] = [];
  const existentes: string[] = [];
  const errores: { numeroPoliza: string; mensaje: string }[] = [];
  for (const numero of numeros) {
    const local = polizasGnp().find((p) => sinCeros(p.numero_poliza) === sinCeros(numero));
    if (local) {
      existentes.push(local.numero_poliza);
      continue;
    }
    try {
      const { recibos, ultimoPago: p } = await recibosPolizaGnp(numero);
      if (!p || !p.vigenciaInicio || !p.vigenciaFin) {
        throw new Error("GNP no tiene recibos pagados de esta póliza; captúrala a mano.");
      }
      const forma = FORMA_POR_PARCIALIDADES[p.parcialidades] ?? "ANUAL";
      const info = db
        .prepare(
          `INSERT INTO policies
            (numero_poliza, ramo, aseguradora, asegurado, prima_neta, prima_total,
             vigencia_inicio, vigencia_fin, notas, forma_pago)
           VALUES (?, 'Autos', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          numeroPoliza(numero),
          ASEGURADORA,
          p.contratante,
          redondear(p.primaNetaRecibo * p.parcialidades),
          redondear(p.recibo.primaTotal * p.parcialidades),
          p.vigenciaInicio,
          p.vigenciaFin,
          p.parcialidades > 1
            ? `Alta automática desde la consulta de recibos de GNP (${p.parcialidades} parcialidades). GNP solo informa el último pago: registra a mano los recibos anteriores.`
            : "Alta automática desde la consulta de recibos de GNP (pago anual).",
          forma,
        );
      aplicarRecibos(Number(info.lastInsertRowid), recibos, fechaCorte, ASEGURADORA);
      altas.push(numeroPoliza(numero));
    } catch (err) {
      errores.push({ numeroPoliza: numeroPoliza(numero), mensaje: err instanceof Error ? err.message : String(err) });
    }
  }
  return { altas, existentes, errores };
}

export async function sincronizarGnp(fechaCorte: string): Promise<ResultadoFuente> {
  const resultado: ResultadoFuente = {
    aseguradora: ASEGURADORA,
    estado: "OK",
    mensaje: "",
    polizasRevisadas: 0,
    pagosNuevos: 0,
    cancelaciones: 0,
    errores: [],
  };
  if (!configurado()) {
    return { ...resultado, estado: "SIN_CONFIGURAR", mensaje: "Faltan las credenciales del web service de GNP." };
  }
  for (const p of polizasPorRevisar(fechaCorte)) {
    resultado.polizasRevisadas++;
    try {
      const { recibos } = await recibosPolizaGnp(p.numero_poliza);
      resultado.pagosNuevos += aplicarRecibos(p.id, sinDegradarPagados(p.id, recibos), fechaCorte, ASEGURADORA).pagosNuevos;
    } catch (err) {
      resultado.errores.push({
        numeroPoliza: p.numero_poliza,
        mensaje: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (resultado.errores.length && resultado.errores.length === resultado.polizasRevisadas) {
    resultado.estado = "ERROR";
  }
  resultado.mensaje = `${resultado.polizasRevisadas} pólizas consultadas, ${resultado.pagosNuevos} pagos nuevos, ${resultado.errores.length} con error.`;
  return resultado;
}
