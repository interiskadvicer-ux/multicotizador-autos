// Emisión de Banorte: recotiza el paquete elegido → /auto/guardar/cotizacion
// (devuelve numCotizacion) → /auto/poliza → /impresion/poliza/{numCotizacion}.
import type { CotizacionGuardada } from "@/lib/cotizaciones";
import { resolverDescuento } from "@/insurers/base";
import { BanorteError, llamarBanorte } from "./client";
import { getBanorteConfig } from "./config";
import { cotizarBanorteReal, type ContextoCotizacionBanorte } from "./cotizacion";

const ESTADO_CIVIL: Record<string, string> = {
  S: "SOLTERO",
  C: "CASADO",
  D: "DIVORCIADO",
  V: "VIUDO",
};

const sinAcentos = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();

export function ambienteEmisionBanorte(): "produccion" | "pruebas" {
  return /-pre\.|pre\b|qa|test/i.test(getBanorteConfig().baseUrl) ? "pruebas" : "produccion";
}

function partirNombre(completo: string) {
  const p = sinAcentos(completo).trim().split(/\s+/).filter(Boolean);
  if (p.length < 2) return null;
  return { nombre: p.slice(0, -1).join(" "), apellidoPaterno: p[p.length - 1], apellidoMaterno: "" };
}

export function faltantesEmisionBanorte(cot: CotizacionGuardada): string[] {
  const c = cot.contratante;
  const v = cot.detalleVehiculo;
  const faltan: string[] = [];
  const req = (ok: unknown, campo: string) => !ok && faltan.push(campo);
  req(cot.request?.vehiculo?.claveBanorte, "clave del vehículo de Banorte");
  req(cot.request?.formaPago === "CONTADO", "forma de pago de contado (Banorte se cotiza y emite de contado)");
  req(c, "contratante");
  if (!c) return faltan;
  if (c.tipoPersona !== "FISICA")
    req(partirNombre(cot.request?.conductor?.nombre ?? ""), "nombre y apellido del conductor");
  if (c.tipoPersona === "FISICA") {
    req(c.nombres, "nombre(s)");
    req(c.apellidoPaterno, "apellido paterno");
    req(c.genero, "género");
    req(c.estadoCivil, "estado civil");
    req(/^\d{4}-\d{2}-\d{2}$/.test(c.fechaNacimiento ?? ""), "fecha de nacimiento");
  } else {
    req(c.nombre, "razón social");
  }
  req(c.rfc, "RFC");
  req(c.calle, "calle");
  req(c.numExterior, "número exterior");
  req(c.colonia, "colonia");
  req(/^\d{5}$/.test(c.cp), "código postal");
  req(c.telefono || c.celular || c.email, "teléfono o correo");
  req(v?.serie, "número de serie");
  req(v?.motor, "número de motor");
  req(v?.placas, "placas");
  return faltan;
}

// Banorte lista los conductos de cobro permitidos al cotizar; sin cobro en
// línea se usa el que no requiere tarjeta ni cuenta.
function conductoSinCargo(ctx: ContextoCotizacionBanorte): string {
  const nombres = ctx.conductosCobro.map((c) => c.nombreConducto ?? "").filter(Boolean);
  const elegido =
    nombres.find((n) => /AGENTE|EFECTIVO|REFERENCIA|VENTANILLA|INTERMEDIARIO/i.test(n)) ??
    nombres.find((n) => !/TARJETA|CLABE|CUENTA|CHEQUE|DOMICILIA/i.test(n));
  if (!elegido)
    throw new BanorteError(
      `Banorte solo permite cobro con ${nombres.join(", ") || "conductos no informados"}; emite en su portal.`,
    );
  return elegido;
}

export interface PolizaBanorteEmitida {
  numeroPoliza: string;
  numCotizacion: number;
  primaNeta?: number;
  primaTotal?: number;
  pdf?: Buffer;
}

export async function emitirCotizacionBanorte(
  cot: CotizacionGuardada,
  inicioVigencia: string,
): Promise<PolizaBanorteEmitida> {
  const faltan = faltantesEmisionBanorte(cot);
  if (faltan.length) throw new BanorteError(`Faltan datos para emitir en Banorte: ${faltan.join(", ")}.`);
  const c = cot.contratante!;
  const v = cot.detalleVehiculo!;
  const fisica = c.tipoPersona === "FISICA";
  const request = { ...cot.request, paquete: cot.seleccion?.paquete ?? cot.request.paquete };
  const descuento = resolverDescuento(request, "banorte", getBanorteConfig().descuentoDefault);
  let ctx: ContextoCotizacionBanorte | undefined;
  const cotizado = await cotizarBanorteReal(
    "banorte",
    "Banorte",
    request,
    descuento,
    request.vehiculo.claveBanorte!.trim(),
    (x) => (ctx = x),
  );
  if (cotizado.status !== "success" || !ctx)
    throw new BanorteError(cotizado.error ?? "Banorte no cotizó para emitir.");
  const esperada = cot.primaTotal;
  const nueva = cotizado.prima?.primaTotal;
  if (esperada != null && nueva != null && Math.abs(nueva - esperada) > 1)
    throw new BanorteError(
      `La prima cambió de $${esperada.toFixed(2)} a $${nueva.toFixed(2)}. Vuelve a cotizar y revisa antes de emitir.`,
    );
  const conducto = conductoSinCargo(ctx);

  const contacto = [
    ...((c.telefono || c.celular) ? [{ nombre: "telefono", valor: (c.telefono || c.celular)!.replace(/\D/g, "") }] : []),
    ...(c.email ? [{ nombre: "email", valor: c.email.trim() }] : []),
  ];
  const calle = c.calle.trim();
  const numExt = (c.numExterior ?? "").trim();
  const calleSinNumero =
    numExt && calle.toUpperCase().endsWith(` ${numExt.toUpperCase()}`) ? calle.slice(0, -numExt.length).trim() : calle;
  const nombre = fisica ? sinAcentos(c.nombres!) : "";
  const apellidoPaterno = fisica ? sinAcentos(c.apellidoPaterno!) : "";
  const apellidoMaterno = fisica ? sinAcentos(c.apellidoMaterno ?? "") : "";
  const razonSocial = sinAcentos(c.nombre);
  const persona = {
    tipoPersona: fisica ? "FÍSICA" : "MORAL",
    rfc: c.rfc.trim().toUpperCase(),
    ...(c.curp ? { curp: c.curp.trim().toUpperCase() } : {}),
    ...(fisica
      ? {
          fechaNacimiento: `${c.fechaNacimiento} 00:00:00`,
          nombre,
          apellidoPaterno,
          apellidoMaterno,
          estadoCivil: ESTADO_CIVIL[c.estadoCivil!],
          sexo: c.genero === "M" ? "FEMENINO" : "MASCULINO",
        }
      : { razonSocial }),
    domicilio: {
      calle: sinAcentos(calleSinNumero),
      numero: numExt,
      codigoPostal: c.cp,
      estado: sinAcentos(c.estado || ctx.nombreEstado || ""),
      municipio: sinAcentos(c.municipio || ctx.nombreMunicipio || ""),
      colonia: sinAcentos(c.colonia),
    },
    formasContacto: contacto,
  };

  const guardada = await llamarBanorte<{ numCotizacion?: number; polizas?: Array<{ numCotizacion?: number }> }>({
    metodo: "POST",
    ruta: "/auto/guardar/cotizacion",
    body: {
      ...ctx.cuerpo,
      items: ctx.items,
      nombreVigencia: ctx.vigencia,
      valorDescuento: ctx.descuento,
      nombreFormaPago: ctx.resumen.nombreFormaPago,
      resumenCotizacion: ctx.resumen,
      prospecto: {
        tipoPersona: persona.tipoPersona,
        ...(fisica
          ? { nombre, apellidoPaterno, apellidoMaterno }
          : { razonSocial }),
        formasContacto: contacto,
      },
      referencia: `COT-${cot.id}`,
    },
  });
  const numCotizacion = Number(guardada.numCotizacion ?? guardada.polizas?.[0]?.numCotizacion);
  if (!numCotizacion) throw new BanorteError("Banorte no devolvió el número de cotización guardada.");

  const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
  const emitida = await llamarBanorte<{ numPoliza?: string; numCotizacion?: number }>({
    metodo: "POST",
    ruta: "/auto/poliza",
    body: {
      numCotizacion,
      vehiculoEmision: {
        numPlaca: v.placas.trim().toUpperCase(),
        numSerie: v.serie.trim().toUpperCase(),
        numMotor: v.motor.trim().toUpperCase(),
      },
      referencia: `COT-${cot.id}`,
      nombreServicio: "PARTICULAR",
      contratante: persona,
      asegurado: persona,
      conductores: [
        {
          ...(fisica
            ? { nombre, apellidoPaterno, apellidoMaterno, sexo: c.genero === "M" ? "FEMENINO" : "MASCULINO" }
            : {
                ...partirNombre(cot.request.conductor.nombre)!,
                sexo: cot.request.conductor.genero === "F" ? "FEMENINO" : "MASCULINO",
              }),
        },
      ],
      ...(inicioVigencia !== hoy ? { emision: { fechaInicioVigencia: `${inicioVigencia} 00:00:00` } } : {}),
      conductoCobro: { conducto },
    },
  });
  if (!emitida.numPoliza) throw new BanorteError("Banorte no devolvió número de póliza.");
  const pdf = await imprimirPolizaBanorte(numCotizacion).catch(() => undefined);
  return { numeroPoliza: String(emitida.numPoliza), numCotizacion, primaNeta: cotizado.prima?.primaNeta, primaTotal: cotizado.prima?.primaTotal, pdf };
}

export async function imprimirPolizaBanorte(numCotizacion: number): Promise<Buffer> {
  const docs = await llamarBanorte<string[]>({ metodo: "GET", ruta: `/impresion/poliza/${numCotizacion}` });
  for (const d of Array.isArray(docs) ? docs : [docs]) {
    const pdf = Buffer.from(String(d), "base64");
    if (pdf.subarray(0, 4).toString() === "%PDF") return pdf;
  }
  throw new BanorteError("Banorte no devolvió el PDF de la póliza.");
}
