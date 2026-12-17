import { NextResponse } from "next/server";
import { requireApiSesion } from "@/lib/api-auth";
import type { SesionUsuario } from "@/domain/admin";
import { conEmisionExclusiva, emitirCotizacion, obtenerCotizacion } from "@/lib/cotizaciones";
import { registrarActividad } from "@/lib/activity";
import { guardarCaratula } from "@/lib/polizas";
import {
  ambienteEmisionGnp,
  emitirCotizacionGnp,
  faltantesEmisionGnp,
} from "@/lib/gnp/emision";

async function cargar(id: string) {
  const { sesion, error } = await requireApiSesion(["ADMIN"]);
  if (error) return { error };
  const cot = obtenerCotizacion(Number(id));
  if (!cot || cot.seleccion?.aseguradoraId !== "gnp") {
    return {
      error: NextResponse.json({ error: "Cotización de GNP no encontrada." }, { status: 404 }),
    };
  }
  return { sesion, cot };
}

// Datos faltantes y ambiente en el que se emitiría.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await cargar(params.id);
  if (r.error) return r.error;
  return NextResponse.json({
    ambiente: ambienteEmisionGnp(),
    updatedAt: r.cot.updatedAt,
    faltantes: faltantesEmisionGnp(r.cot),
  });
}

// Emite la póliza en GNP y la registra en el control de pólizas con su carátula.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const r = await cargar(params.id);
  if (r.error) return r.error;
  const respuesta = await conEmisionExclusiva(r.cot.id, () => emitir(req, r.sesion, r.cot.id));
  return (
    respuesta ??
    NextResponse.json({ error: "La cotización ya se está emitiendo." }, { status: 409 })
  );
}

async function emitir(req: Request, sesion: SesionUsuario, id: number) {
  const cot = obtenerCotizacion(id)!;
  if (cot.estado === "EMITIDA" || cot.estado === "CANCELADA") {
    return NextResponse.json({ error: "La cotización ya no se puede emitir." }, { status: 409 });
  }
  const body = (await req.json().catch(() => null)) as { vigenciaInicio?: string; updatedAt?: string } | null;
  if (body?.updatedAt !== cot.updatedAt) {
    return NextResponse.json(
      { error: "La cotización cambió después de que la revisaste. Revísala y vuelve a emitir." },
      { status: 409 },
    );
  }
  const vigenciaInicio = String(body?.vigenciaInicio ?? "");
  const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(vigenciaInicio) || vigenciaInicio < hoy) {
    return NextResponse.json(
      { error: "El inicio de vigencia no puede ser anterior a hoy." },
      { status: 422 },
    );
  }
  const ambiente = ambienteEmisionGnp();
  let poliza;
  try {
    poliza = await emitirCotizacionGnp(cot, vigenciaInicio);
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : "GNP no emitió la póliza.";
    registrarActividad(sesion, "GNP_EMISION_ERROR", `Cotización #${cot.id} (${ambiente}): ${mensaje}`);
    return NextResponse.json({ error: mensaje }, { status: 502 });
  }
  let caratula: string | null = null;
  try {
    caratula = poliza.pdf ? guardarCaratula(poliza.pdf) : null;
  } catch {
    caratula = null;
  }
  const notas = `Emitida en GNP (${ambiente}) · versión ${poliza.version} · recibo pendiente de pago en GNP`;
  const polizaId = emitirCotizacion(
    cot,
    poliza.numeroPoliza,
    vigenciaInicio,
    notas,
    sesion.id,
    caratula,
    { primaNeta: poliza.primaNeta, primaTotal: poliza.primaTotal },
  );
  registrarActividad(
    sesion,
    "COTIZACION_EMITIDA",
    `Cotización #${cot.id} → póliza GNP ${poliza.numeroPoliza} (registro #${polizaId})`,
  );
  return NextResponse.json({
    resultado: {
      numeroPoliza: poliza.numeroPoliza,
      ambiente,
      primaTotal: poliza.primaTotal,
      caratulaGuardada: Boolean(caratula),
    },
    impresion: caratula
      ? undefined
      : { mensaje: "GNP no devolvió el PDF; descárgalo de su portal.", documentos: [] },
    cotizacion: obtenerCotizacion(cot.id),
  });
}
