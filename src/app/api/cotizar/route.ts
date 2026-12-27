import { NextResponse } from "next/server";
import {
  TIPOS_VALOR,
  type CoberturasPersonalizadas,
  type CotizacionRequest,
  type TipoValor,
} from "@/domain/types";
import { cotizarPaquetes } from "@/lib/quote-service";
import { sonAdicionalesValidas } from "@/lib/coberturas-adicionales";
import { requireApiSesion } from "@/lib/api-auth";
import { registrarActividad } from "@/lib/activity";
import { firmarResultados } from "@/lib/firma-cotizacion";

const PAQUETES_VALIDOS = new Set(["AMPLIA_PLUS", "AMPLIA", "LIMITADA", "RC"]);
const TIPOS_CARGA = new Set(["VACIO", "A", "B"]);
const VALOR_ASEGURADO = { min: 10_000, max: 20_000_000 };

function esTipoValorValido(v: Record<string, unknown>): boolean {
  if (v.tipoValor === undefined || v.tipoValor === "COMERCIAL") return true;
  if (!TIPOS_VALOR.includes(v.tipoValor as TipoValor)) return false;
  if (
    v.fechaFactura !== undefined &&
    (typeof v.fechaFactura !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.fechaFactura))
  )
    return false;
  const monto = v.valorAsegurado;
  return (
    typeof monto === "number" &&
    Number.isFinite(monto) &&
    monto >= VALOR_ASEGURADO.min &&
    monto <= VALOR_ASEGURADO.max
  );
}

const LIMITES_COBERTURAS: Record<
  keyof CoberturasPersonalizadas,
  { min: number; max: number }
> = {
  responsabilidadCivil: { min: 500_000, max: 20_000_000 },
  gastosMedicos: { min: 50_000, max: 5_000_000 },
  deducibleDanosMateriales: { min: 0, max: 30 },
  deducibleRoboTotal: { min: 0, max: 30 },
};

function sonCoberturasValidas(cob: unknown): boolean {
  if (cob === undefined || cob === null) return true;
  if (!cob || typeof cob !== "object") return false;
  const c = cob as Record<string, unknown>;
  return (Object.keys(LIMITES_COBERTURAS) as (keyof CoberturasPersonalizadas)[]).every(
    (k) => {
      const v = c[k];
      if (v === undefined) return true;
      const { min, max } = LIMITES_COBERTURAS[k];
      return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
    },
  );
}

function esRequestValido(body: unknown): body is CotizacionRequest {
  if (!body || typeof body !== "object") return false;
  const b = body as Record<string, unknown>;
  if (
    b.paquetes !== undefined &&
    (!Array.isArray(b.paquetes) ||
      !b.paquetes.every((p) => typeof p === "string" && PAQUETES_VALIDOS.has(p)))
  ) {
    return false;
  }
  if (
    b.aseguradoras !== undefined &&
    (!Array.isArray(b.aseguradoras) ||
      !b.aseguradoras.every((a) => typeof a === "string"))
  ) {
    return false;
  }
  if (!sonCoberturasValidas(b.coberturasPersonalizadas)) return false;
  if (!sonAdicionalesValidas(b.coberturasAdicionales)) return false;
  const v = b.vehiculo as Record<string, unknown> | undefined;
  const c = b.conductor as Record<string, unknown> | undefined;
  if (!v || !c) return false;
  if (!esTipoValorValido(v)) return false;
  if (
    v.tipoCarga !== undefined &&
    !(typeof v.tipoCarga === "string" && TIPOS_CARGA.has(v.tipoCarga))
  ) {
    return false;
  }
  return (
    typeof v.marca === "string" &&
    typeof v.modelo === "string" &&
    typeof v.anio === "number" &&
    typeof v.cp === "string" &&
    typeof c.fechaNacimiento === "string" &&
    typeof b.paquete === "string" &&
    PAQUETES_VALIDOS.has(b.paquete)
  );
}

export async function POST(req: Request) {
  const { sesion, error } = await requireApiSesion([
    "ADMIN",
    "POLIZAS",
    "COTIZADOR",
    "AGENTE",
  ]);
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Cuerpo JSON inválido." },
      { status: 400 },
    );
  }

  if (!esRequestValido(body)) {
    return NextResponse.json(
      { error: "Faltan campos requeridos en la solicitud de cotización." },
      { status: 422 },
    );
  }

  // Los agentes cotizan siempre con el descuento estándar de cada aseguradora.
  if (sesion.rol === "AGENTE") delete body.descuentos;

  const resultados = await cotizarPaquetes(body);
  const paquetes = body.paquetes?.length ? body.paquetes : [body.paquete];
  const alcance = body.aseguradoras?.length
    ? ` [${body.aseguradoras.join(", ")}]`
    : "";
  registrarActividad(
    sesion,
    "COTIZAR",
    `Cotizó ${body.vehiculo.marca} ${body.vehiculo.modelo} ${body.vehiculo.anio} (${paquetes.join("/")})${alcance}`,
  );
  return NextResponse.json({ resultados: firmarResultados(resultados) });
}
