import { NextResponse } from "next/server";
import type { CotizacionRequest } from "@/domain/types";
import { requireApiSesion } from "@/lib/api-auth";
import type { SesionUsuario } from "@/domain/admin";
import { registrarActividad } from "@/lib/activity";
import { resolverDescuento } from "@/insurers/base";
import { hdi } from "@/insurers/hdi";
import { HdiNoConfigurado } from "@/lib/hdi/client";
import { emisionHabilitada } from "@/lib/hdi/config";
import { conEmisionExclusiva, emitirCotizacion, obtenerCotizacion } from "@/lib/cotizaciones";
import { guardarCaratula } from "@/lib/polizas";
import { registrarPago } from "@/lib/pagos";
import {
  CONDUCTO_HDI,
  catalogosEmisionHdi,
  emitirHdi,
  ubicacionHdi,
  type EmisionHdi,
  type PolizaHdi,
} from "@/lib/hdi/emision";

const ROLES = ["ADMIN", "POLIZAS"] as const;

const NO_HABILITADA = () =>
  NextResponse.json(
    { error: "La emisión con HDI no está habilitada." },
    { status: 403 },
  );

function errorHdi(err: unknown) {
  if (err instanceof HdiNoConfigurado)
    return NextResponse.json({ error: err.message }, { status: 503 });
  return NextResponse.json(
    { error: err instanceof Error ? err.message : "Error de HDI." },
    { status: 502 },
  );
}

// Catálogos de emisión; con ?cp= devuelve estado, ciudad y colonias del CP.
export async function GET(req: Request) {
  const { error } = await requireApiSesion([...ROLES]);
  if (error) return error;
  if (!emisionHabilitada()) return NO_HABILITADA();
  const cp = new URL(req.url).searchParams.get("cp");
  try {
    if (cp !== null) {
      if (!/^\d{5}$/.test(cp))
        return NextResponse.json(
          { error: "Código postal inválido." },
          { status: 422 },
        );
      return NextResponse.json(await ubicacionHdi(cp));
    }
    return NextResponse.json(await catalogosEmisionHdi());
  } catch (err) {
    return errorHdi(err);
  }
}

function texto(v: unknown, max = 120): v is string {
  return typeof v === "string" && v.trim().length > 0 && v.length <= max;
}

function esEmisionValida(b: unknown): b is {
  request: CotizacionRequest;
  emision: EmisionHdi;
} {
  if (!b || typeof b !== "object") return false;
  const { request, emision } = b as Record<string, unknown>;
  const r = request as CotizacionRequest | undefined;
  const e = emision as EmisionHdi | undefined;
  if (!r?.vehiculo || !texto(r.vehiculo.claveHdi) || !texto(r.paquete))
    return false;
  if (!e?.contratante || !e.fiscal || !e.unidad) return false;
  const c = e.contratante;
  return (
    [
      c.nombre,
      c.apellidoPaterno,
      c.rfc,
      c.fechaNacimiento,
      c.estadoCivil,
      c.ocupacion,
      c.email,
      c.telefono,
      c.calle,
      c.numeroExterior,
      c.cp,
      c.colonia,
      e.fiscal.regimenFiscal,
      e.unidad.numeroSerie,
    ].every((v) => texto(v)) &&
    (c.sexo === "M" || c.sexo === "F") &&
    Object.hasOwn(CONDUCTO_HDI, e.medioPago)
  );
}

export async function POST(req: Request) {
  const { sesion, error } = await requireApiSesion([...ROLES]);
  if (error) return error;
  if (!emisionHabilitada()) return NO_HABILITADA();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Cuerpo JSON inválido." },
      { status: 400 },
    );
  }
  if (!esEmisionValida(body))
    return NextResponse.json(
      { error: "Faltan datos requeridos para emitir con HDI." },
      { status: 422 },
    );
  const cotizacionId = Number((body as { cotizacionId?: unknown }).cotizacionId);
  if (!cotizacionId) return emitir(sesion, body.request, body.emision);
  if (sesion.rol !== "ADMIN")
    return NextResponse.json({ error: "Solo un administrador emite desde la cotización." }, { status: 403 });
  const respuesta = await conEmisionExclusiva(cotizacionId, async () => {
    const cot = obtenerCotizacion(cotizacionId);
    if (!cot || cot.seleccion?.aseguradoraId !== "hdi")
      return NextResponse.json({ error: "Cotización de HDI no encontrada." }, { status: 404 });
    if (cot.estado === "EMITIDA" || cot.estado === "CANCELADA")
      return NextResponse.json({ error: "La cotización ya no se puede emitir." }, { status: 409 });
    const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
    const inicio = body.emision.inicioVigencia ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inicio) || inicio < hoy)
      return NextResponse.json(
        { error: "Elige un inicio de vigencia de hoy en adelante." },
        { status: 422 },
      );
    const request = { ...cot.request, paquete: cot.seleccion.paquete, paquetes: undefined };
    const res = await emitir(sesion, request, { ...body.emision, inicioVigencia: inicio });
    if (!res.ok) return res;
    const poliza = (await res.clone().json()) as PolizaHdi;
    let caratula: string | null = null;
    try {
      caratula = poliza.pdfBase64 ? guardarCaratula(Buffer.from(poliza.pdfBase64, "base64")) : null;
    } catch {
      caratula = null;
    }
    const e = body.emision;
    const emitida = {
      ...cot,
      contratante: cot.contratante && {
        ...cot.contratante,
        nombre: [e.contratante.nombre, e.contratante.segundoNombre, e.contratante.apellidoPaterno, e.contratante.apellidoMaterno]
          .filter((x) => x?.trim())
          .join(" "),
      },
      detalleVehiculo: cot.detalleVehiculo && { ...cot.detalleVehiculo, serie: e.unidad.numeroSerie },
    };
    const polizaId = emitirCotizacion(
      emitida,
      poliza.poliza,
      inicio,
      `Emitida en HDI · cotización HDI ${poliza.cotizacion}${poliza.pago ? ` · pago ${poliza.pago.resultado} folio ${poliza.pago.folio}` : " · efectivo"}`,
      sesion.id,
      caratula,
      { primaTotal: poliza.primaTotal },
    );
    if (poliza.pago) {
      const importe = Number(poliza.pago.importe.replace(/[^\d.]/g, ""));
      registrarPago(
        {
          polizaId,
          fechaPago: hoy,
          monto: importe > 0 ? importe : poliza.primaTotal,
          referencia: poliza.pago.folio,
          recibo: poliza.pago.recibo,
          notas: `Cobro con tarjeta en HDI (${poliza.pago.tarjeta})`,
        },
        sesion.id,
      );
    }
    registrarActividad(
      sesion,
      "COTIZACION_EMITIDA",
      `Cotización #${cot.id} → póliza HDI ${poliza.poliza} (registro #${polizaId})`,
    );
    return res;
  });
  return (
    respuesta ??
    NextResponse.json({ error: "La cotización ya se está emitiendo." }, { status: 409 })
  );
}

async function emitir(
  sesion: SesionUsuario,
  request: CotizacionRequest,
  emision: EmisionHdi,
) {
  const descuento = Math.min(resolverDescuento(request, hdi.id, hdi.descuentoDefault), hdi.descuentoDefault);
  try {
    const poliza = await emitirHdi(
      request,
      descuento,
      request.vehiculo.claveHdi!.trim(),
      emision,
    );
    registrarActividad(
      sesion,
      "EMITIR",
      `Emitió con HDI la póliza ${poliza.poliza} (cotización ${poliza.cotizacion}, ${request.paquete}${poliza.pago ? `, pago ${poliza.pago.resultado} folio ${poliza.pago.folio}` : ", sin pago en línea"})`,
    );
    return NextResponse.json(poliza);
  } catch (err) {
    return errorHdi(err);
  }
}
