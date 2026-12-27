// Emisión de Seguros El Potosí (Cotizador Dinámico):
//   Poliza/Emitir (folio + plan de pago de Cotizar) → "idePol|numeroPoliza"
//   Documentos/DescargarPoliza (idePol) → PDF de la carátula.
// No hay cobro en línea: la póliza se emite y el recibo queda pendiente de pago.
import {
  ElPotosiError,
  getElPotosiConfig,
  llamarElPotosiBinario,
  llamarElPotosiTexto,
  urlCotizador,
} from "./client";
import { domicilioPorCp } from "./catalogos";
import type { CotizacionGuardada } from "@/lib/cotizaciones";
import { resolverDescuento } from "@/insurers/base";
import { elPotosi } from "@/insurers/elpotosi";
import { cotizarElPotosiReal } from "./cotizacion";

export interface PersonaEmisionElPotosi {
  tipoPersona: "F" | "M";
  nombre: string;
  apellidoPaterno: string;
  apellidoMaterno: string;
  rfc: string;
  fechaNacimiento: string;
  telefono: string;
  telefono2?: string;
  email: string;
  calle: string;
  numeroExterior: string;
  numeroInterior?: string;
  cp: string;
  colonia?: string;
}

export interface EmisionElPotosi {
  folioCotizacion: string;
  formaPagoId: string;
  inicioVigencia: string;
  serie: string;
  motor?: string;
  placa?: string;
  descuento: number;
  contratante: PersonaEmisionElPotosi;
  responsablePago?: PersonaEmisionElPotosi;
  facturacion: {
    nombre: string;
    cpFiscal: string;
    regimenFiscal: string;
    usoCFDI: string;
  };
}

export interface PolizaElPotosi {
  idePol: string;
  numeroPoliza: string;
}

async function persona(p: PersonaEmisionElPotosi) {
  const d = await domicilioPorCp(p.cp, p.colonia, true);
  return {
    nombre: p.nombre,
    apellidoPatern: p.apellidoPaterno,
    apellidoMaterno: p.apellidoMaterno,
    rfC_Completo: p.rfc.toUpperCase(),
    codEstado: d.estado,
    codCiudad: d.ciudad,
    codMunicipio: d.municipio,
    codLocalidad: d.localidad,
    numero: p.numeroExterior,
    numInt: p.numeroInterior ?? "",
    fecNacimiento: p.fechaNacimiento,
    tipoPersona: p.tipoPersona,
    telefono1: p.telefono,
    telefono2: p.telefono2 ?? p.telefono,
    cp: p.cp,
    email: p.email,
    nombreCalle: p.calle,
  };
}

export async function emitirElPotosi(e: EmisionElPotosi): Promise<PolizaElPotosi> {
  const serie = e.serie.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (serie.length !== 17)
    throw new ElPotosiError("El número de serie debe tener 17 caracteres.");
  const cfg = getElPotosiConfig();
  const contratante = await persona(e.contratante);
  const body = {
    folioCotizacion: Number(e.folioCotizacion),
    fecIniVig: e.inicioVigencia,
    formaPagoId: e.formaPagoId,
    codUsr: cfg.usuario,
    CodInter: cfg.intermediario,
    numSerie: serie,
    numMotor: (e.motor ?? "").slice(0, 25),
    numPlaca: (e.placa ?? "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 9),
    descuento: String(e.descuento),
    contratante,
    responsablePago: e.responsablePago ? await persona(e.responsablePago) : contratante,
    datosFacturacion: {
      nombreContribuyente: e.facturacion.nombre,
      codigoPostalFiscal: e.facturacion.cpFiscal,
      regimenFiscal: e.facturacion.regimenFiscal,
      usoCFDI: e.facturacion.usoCFDI,
    },
  };
  const texto = (await llamarElPotosiTexto(urlCotizador("Poliza/Emitir", {}), body))
    .trim()
    .replace(/^"|"$/g, "");
  const [idePol, numeroPoliza] = texto.split("|");
  if (!idePol || !numeroPoliza)
    throw new ElPotosiError(`Respuesta inesperada de El Potosí al emitir: ${texto.slice(0, 200)}`);
  return { idePol, numeroPoliza };
}

export async function descargarPolizaElPotosi(idePol: string): Promise<Buffer> {
  const { usuario } = getElPotosiConfig();
  const { contentType, datos } = await llamarElPotosiBinario(
    urlCotizador("Documentos/DescargarPoliza", { CodUsr: usuario, IdePol: idePol }),
  );
  if (datos.subarray(0, 4).toString() === "%PDF") return datos;
  const texto = datos.toString("utf8").trim().replace(/^"|"$/g, "");
  if (/json|text/.test(contentType) && /^[A-Za-z0-9+/=\s]+$/.test(texto)) {
    const pdf = Buffer.from(texto, "base64");
    if (pdf.subarray(0, 4).toString() === "%PDF") return pdf;
  }
  throw new ElPotosiError(
    `El Potosí no devolvió el PDF de la póliza ${idePol}: ${texto.slice(0, 200)}`,
  );
}

export function ambienteEmisionElPotosi(): "produccion" | "pruebas" {
  return getElPotosiConfig().usuario === "MC010000" ? "pruebas" : "produccion";
}

export function faltantesEmisionElPotosi(cot: CotizacionGuardada): string[] {
  const c = cot.contratante;
  const v = cot.detalleVehiculo;
  const faltan: string[] = [];
  const req = (ok: unknown, campo: string) => !ok && faltan.push(campo);
  req(cot.request?.vehiculo?.claveElPotosi, "clave del vehículo de El Potosí");
  req(["CONTADO", "SEMESTRAL", "TRIMESTRAL"].includes(cot.request?.formaPago), "forma de pago contado, semestral o trimestral");
  req(c, "contratante");
  if (!c) return faltan;
  if (c.tipoPersona === "FISICA") {
    req(c.nombres, "nombre(s)");
    req(c.apellidoPaterno, "apellido paterno");
  } else {
    req(c.nombre, "razón social");
  }
  req(/^\d{4}-\d{2}-\d{2}$/.test(c.fechaNacimiento ?? ""), c.tipoPersona === "FISICA" ? "fecha de nacimiento" : "fecha de constitución");
  req(c.rfc, "RFC");
  req(c.calle, "calle");
  req(c.numExterior, "número exterior");
  req(/^\d{5}$/.test(c.cp), "código postal");
  req(c.telefono || c.celular, "teléfono o celular");
  req(c.email, "correo");
  req(c.regimenFiscal, "régimen fiscal");
  req(c.usoCfdi, "uso del CFDI");
  req((v?.serie ?? "").replace(/[^A-Za-z0-9]/g, "").length === 17, "número de serie de 17 caracteres");
  return faltan;
}

// Vuelve a cotizar el paquete elegido (folio y plan de pago vigentes) y emite.
export async function emitirCotizacionElPotosi(
  cot: CotizacionGuardada,
  inicioVigencia: string,
): Promise<PolizaElPotosi & { primaNeta?: number; primaTotal?: number; pdf?: Buffer }> {
  const faltan = faltantesEmisionElPotosi(cot);
  if (faltan.length)
    throw new ElPotosiError(`Faltan datos para emitir en El Potosí: ${faltan.join(", ")}.`);
  const c = cot.contratante!;
  const v = cot.detalleVehiculo!;
  const request = { ...cot.request, paquete: cot.seleccion?.paquete ?? cot.request.paquete };
  const descuento = resolverDescuento(request, elPotosi.id, elPotosi.descuentoDefault);
  const cotizado = await cotizarElPotosiReal(
    "elpotosi",
    "Seguros El Potosí",
    request,
    descuento,
    request.vehiculo.claveElPotosi!.trim(),
  );
  if (cotizado.status !== "success" || !cotizado.noCotizacion || !cotizado.referenciaEmision)
    throw new ElPotosiError(cotizado.error ?? "El Potosí no devolvió folio para emitir.");
  const esperada = cot.primaTotal;
  const nueva = cotizado.prima?.primaTotal;
  if (esperada != null && nueva != null && Math.abs(nueva - esperada) > 1)
    throw new ElPotosiError(
      `La prima cambió de $${esperada.toFixed(2)} a $${nueva.toFixed(2)}. Vuelve a cotizar y revisa antes de emitir.`,
    );
  const fisica = c.tipoPersona === "FISICA";
  const calle = c.calle.trim();
  const numExt = (c.numExterior ?? "").trim();
  const calleTraeNumero = !!numExt && calle.toUpperCase().endsWith(` ${numExt.toUpperCase()}`);
  const contratante: PersonaEmisionElPotosi = {
    tipoPersona: fisica ? "F" : "M",
    nombre: (fisica ? c.nombres! : c.nombre).trim(),
    apellidoPaterno: fisica ? c.apellidoPaterno!.trim() : "",
    apellidoMaterno: fisica ? (c.apellidoMaterno ?? "").trim() : "",
    rfc: c.rfc.trim(),
    fechaNacimiento: c.fechaNacimiento!,
    telefono: (c.telefono || c.celular || "").replace(/\D/g, ""),
    telefono2: (c.celular || c.telefono || "").replace(/\D/g, ""),
    email: c.email.trim(),
    calle: calleTraeNumero ? calle.slice(0, -numExt.length).trim() : calle,
    numeroExterior: numExt,
    numeroInterior: c.numInterior?.trim(),
    cp: c.cp,
    colonia: c.colonia,
  };
  const poliza = await emitirElPotosi({
    folioCotizacion: cotizado.noCotizacion,
    formaPagoId: cotizado.referenciaEmision,
    inicioVigencia,
    serie: v.serie,
    motor: v.motor,
    placa: v.placas,
    descuento: cotizado.prima?.descuentoPorcentaje ?? descuento,
    contratante,
    facturacion: {
      nombre: fisica ? [contratante.nombre, contratante.apellidoPaterno, contratante.apellidoMaterno].filter(Boolean).join(" ") : contratante.nombre,
      cpFiscal: c.cp,
      regimenFiscal: c.regimenFiscal!,
      usoCFDI: c.usoCfdi!,
    },
  });
  const pdf = await descargarPolizaElPotosi(poliza.idePol).catch(() => undefined);
  return { ...poliza, primaNeta: cotizado.prima?.primaNeta, primaTotal: cotizado.prima?.primaTotal, pdf };
}
