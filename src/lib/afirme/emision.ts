// Emisión de Afirme (Midas Autos): recotiza el paquete elegido (cotizarPoliza
// devuelve idToCotizacion) → emitirPoliza con medio de pago efectivo (15) →
// imprimir (carátula y recibo en PDF).
import type { CotizacionGuardada } from "@/lib/cotizaciones";
import { resolverDescuento } from "@/insurers/base";
import { AfirmeError, llamarAfirme, llamarAfirmeTexto } from "./client";
import { getAfirmeConfig } from "./config";
import { FORMA_PAGO_AFIRME, cotizarAfirmeReal } from "./cotizacion";

const MEDIO_PAGO_EFECTIVO = "15";

interface UbicacionCp {
  stateId?: string;
  cityId?: string;
  mapColonies?: Record<string, string>;
}

const normalizar = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();

export function faltantesEmisionAfirme(cot: CotizacionGuardada): string[] {
  const c = cot.contratante;
  const v = cot.detalleVehiculo;
  const faltan: string[] = [];
  const req = (ok: unknown, campo: string) => !ok && faltan.push(campo);
  req(cot.request?.vehiculo?.claveAfirme, "clave del vehículo de Afirme");
  req(c, "contratante");
  if (!c) return faltan;
  if (c.tipoPersona === "FISICA") {
    req(c.nombres, "nombre(s)");
    req(c.apellidoPaterno, "apellido paterno");
    req(c.genero, "género");
    req(c.estadoCivil, "estado civil");
  } else {
    req(c.nombre, "razón social");
  }
  req(/^\d{4}-\d{2}-\d{2}$/.test(c.fechaNacimiento ?? ""), c.tipoPersona === "FISICA" ? "fecha de nacimiento" : "fecha de constitución");
  req(c.rfc, "RFC");
  req(c.calle, "calle");
  req(c.numExterior, "número exterior");
  req(c.colonia, "colonia");
  req(/^\d{5}$/.test(c.cp), "código postal");
  req(c.telefono || c.celular, "teléfono o celular");
  req(c.email, "correo");
  req(v?.serie, "número de serie");
  req(v?.motor, "número de motor");
  req(v?.placas, "placas");
  return faltan;
}

function fechaHora(fecha: string): string {
  return `${fecha} 12:00:00`;
}

function finVigencia(inicio: string): string {
  const [a, m, d] = inicio.split("-");
  return `${Number(a) + 1}-${m}-${d}`;
}

export interface PolizaAfirme {
  idPoliza: string;
  numeroPoliza: string;
  primaNeta?: number;
  primaTotal?: number;
  pdf?: Buffer;
}

export async function emitirCotizacionAfirme(
  cot: CotizacionGuardada,
  inicioVigencia: string,
): Promise<PolizaAfirme> {
  const faltan = faltantesEmisionAfirme(cot);
  if (faltan.length) throw new AfirmeError(`Faltan datos para emitir en Afirme: ${faltan.join(", ")}.`);
  const c = cot.contratante!;
  const v = cot.detalleVehiculo!;
  const fisica = c.tipoPersona === "FISICA";
  const request = { ...cot.request, paquete: cot.seleccion?.paquete ?? cot.request.paquete };
  const descuento = resolverDescuento(request, "afirme", getAfirmeConfig().descuentoDefault);
  const [cotizado, ubicacion] = await Promise.all([
    cotizarAfirmeReal("afirme", "Afirme", request, descuento, request.vehiculo.claveAfirme!.trim()),
    llamarAfirme<UbicacionCp>("getLocationByCP", { codigoPostal: c.cp }),
  ]);
  if (cotizado.status !== "success" || !cotizado.noCotizacion)
    throw new AfirmeError(cotizado.error ?? "Afirme no devolvió el id de cotización para emitir.");
  const esperada = cot.primaTotal;
  const nueva = cotizado.prima?.primaTotal;
  if (esperada != null && nueva != null && Math.abs(nueva - esperada) > 1)
    throw new AfirmeError(
      `La prima cambió de $${esperada.toFixed(2)} a $${nueva.toFixed(2)}. Vuelve a cotizar y revisa antes de emitir.`,
    );
  if (!ubicacion.stateId || !ubicacion.cityId)
    throw new AfirmeError(`Afirme no reconoce el código postal ${c.cp}.`);
  const colonia = Object.entries(ubicacion.mapColonies ?? {}).find(
    ([, nombre]) => normalizar(nombre) === normalizar(c.colonia),
  );
  if (!colonia)
    throw new AfirmeError(`Afirme no tiene la colonia "${c.colonia}" en el código postal ${c.cp}.`);

  const calle = c.calle.trim();
  const numExt = (c.numExterior ?? "").trim();
  const calleTraeNumero = !!numExt && calle.toUpperCase().endsWith(` ${numExt.toUpperCase()}`);
  const telefono = (c.telefono || c.celular || "").replace(/\D/g, "");
  const nacimiento = fechaHora(c.fechaNacimiento!);
  const nombre = (fisica ? c.nombres! : c.nombre).trim();
  const json = {
    idCotizacion: Number(cotizado.noCotizacion),
    documentacionCompleta: "true",
    fechaInicioVigencia: fechaHora(inicioVigencia),
    fechaFinVigencia: fechaHora(finVigencia(inicioVigencia)),
    autoInciso: {
      conductor: fisica
        ? {
            nombreConductor: nombre,
            apellidoPaternoConductor: c.apellidoPaterno!.trim(),
            apellidoMaternoConductor: (c.apellidoMaterno ?? "").trim(),
            fechaNacimiento: nacimiento,
            numeroLicencia: "",
            ocupacion: "",
          }
        : undefined,
      numeroMotor: v.motor.trim(),
      numeroSerie: v.serie.trim().toUpperCase(),
      placa: v.placas.trim().toUpperCase(),
      emailContacto: c.email.trim(),
    },
    paquete: { idFormaPago: Number(FORMA_PAGO_AFIRME[request.formaPago]) },
    conductoCobro: { idMedioPago: MEDIO_PAGO_EFECTIVO },
    contratante: {
      idTipoPersona: fisica ? 1 : 2,
      nombreContratante: nombre,
      apellidoPaterno: fisica ? c.apellidoPaterno!.trim() : "",
      apellidoMaterno: fisica ? (c.apellidoMaterno ?? "").trim() : "",
      rfc: c.rfc.trim().toUpperCase(),
      ...(c.regimenFiscal ? { regimenFiscal: c.regimenFiscal, requiereFactura: 1 } : {}),
      ...(c.usoCfdi ? { usoCFDI: c.usoCfdi } : {}),
      ...(fisica ? { claveSexo: c.genero === "M" ? "F" : "M", claveEstadoCivil: c.estadoCivil } : {}),
      fechaNacimiento: nacimiento,
      codigoPostal: c.cp,
      idCiudad: ubicacion.cityId,
      idEstado: ubicacion.stateId,
      claveColonia: colonia[0],
      nombreColonia: colonia[1].trim(),
      calle: calleTraeNumero ? calle.slice(0, -numExt.length).trim() : calle,
      numero: numExt,
      telefonoCasa: telefono,
      telefonoOficina: "",
      email: c.email.trim(),
    },
    asegurado: { igualarContratante: true },
  };
  const texto = await llamarAfirmeTexto("emitirPoliza", { json: JSON.stringify(json) });
  let r: { idPoliza?: number | string; numeroPoliza?: string; mensaje?: string };
  try {
    r = JSON.parse(texto);
  } catch {
    throw new AfirmeError(texto.replace(/\s+/g, " ").slice(0, 300));
  }
  if (!r.numeroPoliza) throw new AfirmeError(r.mensaje ?? "Afirme no devolvió número de póliza.");
  const pdf = await imprimirPolizaAfirme(r.numeroPoliza, r.idPoliza).catch(() => undefined);
  return {
    idPoliza: String(r.idPoliza ?? ""),
    numeroPoliza: r.numeroPoliza,
    primaNeta: cotizado.prima?.primaNeta,
    primaTotal: cotizado.prima?.primaTotal,
    pdf,
  };
}

export async function imprimirPolizaAfirme(
  numeroPoliza: string,
  idPoliza?: number | string,
): Promise<Buffer> {
  const texto = await llamarAfirmeTexto("imprimir", {
    json: JSON.stringify({
      numeroPoliza,
      ...(idPoliza ? { idPoliza: Number(idPoliza) } : {}),
      caratula: true,
      recibo: true,
      todosLosIncisos: true,
      certificadoNUPorInciso: true,
      anexos: false,
      condicionesEspeciales: false,
      situacionActual: false,
      incluirReferenciasBancarias: true,
      aviso: false,
      derechos: false,
    }),
  });
  let b64 = texto.replace(/^"|"$/g, "");
  try {
    const j = JSON.parse(texto);
    b64 = typeof j === "string" ? j : String(j.pdf ?? j.bytes ?? j.archivo ?? j.data ?? "");
  } catch {
    /* texto plano en base64 */
  }
  const pdf = Buffer.from(b64.replace(/\s+/g, ""), "base64");
  if (pdf.subarray(0, 4).toString() !== "%PDF")
    throw new AfirmeError(`Afirme no devolvió el PDF de la póliza: ${texto.slice(0, 200)}`);
  return pdf;
}
