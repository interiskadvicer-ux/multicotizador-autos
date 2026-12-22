// Emisión de GNP (Web Service Preferente):
//   cotizador/cotizar (vigencia de la emisión) → emisor/emisor/emitir
//   impresion/buscarPoliza → URL del PDF de la carátula, que guardamos.
// Vía de pago "IN" (intermediario): la póliza se emite y el recibo queda
// pendiente de pago en GNP.
import fs from "node:fs";
import path from "node:path";
import type { CotizacionGuardada } from "@/lib/cotizaciones";
import { directorioArchivos } from "@/lib/db";
import { resolverDescuento } from "@/insurers/base";
import { gnp } from "@/insurers/gnp";
import { catalogo } from "./catalogos";
import { GnpError, bloques, escapeXml, postGnp, valor } from "./client";
import { getGnpConfig } from "./config";
import {
  COMISION,
  PERIODICIDAD,
  concepto,
  coberturasXml,
  cotizarParaEmisionGnp,
  edad,
  elemento,
  fecha,
  xmlTipoValor,
} from "./cotizacion";

export interface PolizaGnp {
  numeroPoliza: string;
  version: string;
  primaNeta: number;
  primaTotal: number;
  pdf?: Buffer;
}

export function ambienteEmisionGnp(): "produccion" | "pruebas" {
  return getGnpConfig().baseUrl.includes("api.service.gnp.com.mx") ? "produccion" : "pruebas";
}

const soloDigitos = (s?: string) => (s ?? "").replace(/\D/g, "");
const serieLimpia = (s?: string) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const x = (s: string | number | undefined) => escapeXml(String(s ?? "").trim());

export function faltantesEmisionGnp(cot: CotizacionGuardada): string[] {
  const c = cot.contratante;
  const v = cot.detalleVehiculo;
  const faltan: string[] = [];
  const req = (ok: unknown, campo: string) => !ok && faltan.push(campo);
  req(cot.request?.vehiculo?.claveGnp, "clave del vehículo de GNP");
  req(c, "contratante");
  if (!c) return faltan;
  req(c.tipoPersona === "FISICA", "persona física (GNP por ahora solo emite a personas físicas)");
  req(c.nombres, "nombre(s)");
  req(c.apellidoPaterno, "apellido paterno");
  req(/^\d{4}-\d{2}-\d{2}$/.test(c.fechaNacimiento ?? ""), "fecha de nacimiento");
  req(c.genero, "género");
  req(c.nacionalidad !== "2", "nacionalidad mexicana (a extranjeros emítelos en el portal de GNP)");
  req(c.estadoCivil, "estado civil");
  req(c.rfc, "RFC");
  req(c.calle, "calle");
  req(c.numExterior, "número exterior");
  req(c.colonia, "colonia");
  req(c.gnpColonia, "colonia del catálogo de GNP");
  req(/^\d{5}$/.test(c.cp), "código postal");
  req(soloDigitos(c.celular || c.telefono).length >= 10, "teléfono o celular de 10 dígitos");
  req(c.email, "correo");
  req(c.regimenFiscal, "régimen fiscal");
  req(/^[A-Z0-9]{13}\d{4}$/.test(serieLimpia(v?.serie)), "número de serie de 17 caracteres (los últimos 4 numéricos)");
  return faltan;
}

// Estado, municipio y colonia con las claves de los catálogos de GNP.
async function ubicacionGnp(cp: string, claveColonia?: string) {
  const filtro: Array<[string, string]> = [["CODIGO_POSTAL", cp]];
  const [estados, municipios, colonias] = await Promise.all([
    catalogo("ESTADO", filtro),
    catalogo("MUNICIPIO", filtro),
    catalogo("COLONIA", filtro),
  ]);
  const estado = estados.flat()[0];
  if (!estado?.clave) throw new GnpError(`GNP no reconoce el código postal ${cp}.`);
  const municipio = municipios.flat()[0];
  const col = claveColonia ? colonias.flat().find((e) => e.clave === claveColonia) : undefined;
  if (claveColonia && !col)
    throw new GnpError(`La colonia elegida no está en el catálogo de GNP para el código postal ${cp}. Elígela de nuevo.`);
  return { estado, municipio, colonia: col };
}

// Calle sin el número cuando se capturó junto ("AV JUAREZ EXT. 530 INT 9");
// el interior escrito en la calle se conserva si no se capturó aparte.
function separarNumero(calle: string, numExt: string): { calle: string; interior: string } {
  if (!numExt) return { calle, interior: "" };
  const num = numExt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[-\s]+/g, "[-\\s]?");
  const m = new RegExp(`\\s(?:(?:NO|NUM|EXT|ETX|#)\\.?\\s*)*${num}(?:\\s+(?:INTERIOR|INT|DEPTO|DEP)\\.?\\s*(\\S+))?\\s*$`, "i").exec(calle);
  return m && m.index > 0 ? { calle: calle.slice(0, m.index).trim(), interior: m[1] ?? "" } : { calle, interior: "" };
}

const normalizarNombre = (n: string) =>
  n.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toUpperCase();

const TIPOS_VIA: Array<[RegExp, string]> = [
  [/^(BLVD|BOULEVARD|BULEVAR)\b/i, "BL"],
  [/^(AV|AVE|AVENIDA)\b/i, "AV"],
];
const tipoVia = (calle: string) => TIPOS_VIA.find(([re]) => re.test(calle.trim()))?.[1] ?? "CL";

function telefonoXml(numero: string): string {
  const diez = numero.slice(-10);
  const lada = /^(55|56|33|81)/.test(diez) ? diez.slice(0, 2) : diez.slice(0, 3);
  return (
    `<TELEFONOS><TELEFONO><CVE_LADA>044</CVE_LADA><CVE_LADA_NACIONAL>${lada}</CVE_LADA_NACIONAL>` +
    `<NUMERO_TELEFONO>${diez.slice(lada.length)}</NUMERO_TELEFONO></TELEFONO></TELEFONOS>`
  );
}

// Guarda la entrada y salida de cada emisión (sin contraseña) para revisiones
// y la certificación de GNP.
function guardarXml(nombre: string, xml: string) {
  try {
    const limpio = xml.replace(/<PASSWORD>[^<]*<\/PASSWORD>/g, "<PASSWORD>********</PASSWORD>");
    fs.writeFileSync(path.join(directorioArchivos("gnp-xml"), `${Date.now()}-${nombre}.xml`), limpio);
  } catch {
    // El registro no debe impedir la emisión.
  }
}

export async function imprimirPolizaGnp(numeroPoliza: string, version = "0"): Promise<Buffer> {
  const cfg = getGnpConfig();
  const xml = await postGnp(
    "/impresion/buscarPoliza",
    `<IMPRESION_POLIZA><USUARIO>${x(cfg.usuario)}</USUARIO><PASSWORD>${x(cfg.password)}</PASSWORD>` +
      `<NUM_POLIZA>${x(numeroPoliza)}</NUM_POLIZA><NUM_VERSION>${x(version)}</NUM_VERSION>` +
      `<EXTENSION_ARCHIVO>PDF</EXTENSION_ARCHIVO></IMPRESION_POLIZA>`,
    cfg,
  );
  const url = valor(xml, "URL_DOCUMENTO") || (xml.match(/"URL_DOCUMENTO"\s*:\s*"([^"]+)"/)?.[1] ?? "");
  if (!url) throw new GnpError("GNP no devolvió la liga del PDF de la póliza.");
  const res = await fetch(url.replace(/&amp;/g, "&"), { cache: "no-store" });
  const pdf = Buffer.from(await res.arrayBuffer());
  if (pdf.subarray(0, 4).toString() !== "%PDF") throw new GnpError("La liga de GNP no devolvió un PDF.");
  return pdf;
}

// Vuelve a cotizar el paquete elegido con la vigencia de la emisión y emite.
export async function emitirCotizacionGnp(cot: CotizacionGuardada, inicioVigencia: string): Promise<PolizaGnp> {
  const faltan = faltantesEmisionGnp(cot);
  if (faltan.length) throw new GnpError(`Faltan datos para emitir en GNP: ${faltan.join(", ")}.`);
  const cfg = getGnpConfig();
  const c = cot.contratante!;
  const v = cot.detalleVehiculo!;
  const request = { ...cot.request, paquete: cot.seleccion?.paquete ?? cot.request.paquete };
  const descuento = resolverDescuento(request, gnp.id, gnp.descuentoDefault);
  const inicio = new Date(`${inicioVigencia}T12:00:00`);
  const fin = new Date(inicio);
  fin.setFullYear(fin.getFullYear() + 1);

  const [cotizado, domicilio, circulacion] = await Promise.all([
    cotizarParaEmisionGnp(request, request.vehiculo.claveGnp!.trim(), descuento, inicio),
    ubicacionGnp(c.cp, c.gnpColonia),
    ubicacionGnp(request.vehiculo.cp),
  ]);
  const { numero, paquete, clave, aplicado } = cotizado;
  const primaTotal = concepto(paquete, /^TOTAL_PAGAR$/);
  const esperada = cot.primaTotal;
  if (esperada != null && Math.abs(primaTotal - esperada) > 1)
    throw new GnpError(
      `La prima cambió de $${esperada.toFixed(2)} a $${primaTotal.toFixed(2)}. Vuelve a cotizar y revisa antes de emitir.`,
    );

  const calle = c.calle.trim();
  const numExt = (c.numExterior ?? "").trim();
  const { calle: calleSinNumero, interior } = separarNumero(calle, numExt);
  const numInt = c.numInterior?.trim() || interior;
  const nombreCompleto = [c.nombres, c.apellidoPaterno, c.apellidoMaterno].map((s) => s?.trim()).filter(Boolean).join(" ");
  const municipio = domicilio.municipio?.nombre || c.municipio;
  const cond = request.conductor;
  const mismoConductor =
    cond.fechaNacimiento === c.fechaNacimiento && normalizarNombre(cond.nombre) === normalizarNombre(nombreCompleto);
  const comision = COMISION[clave.tipo];
  const cesion = Math.round((aplicado / comision) * 10000) / 100;

  const datosFiscales = domicilio.colonia && domicilio.municipio
    ? `<DATOS_FISCALES><RFC>${x(c.rfc.toUpperCase())}</RFC><NOMBRE_RAZON_SOCIAL>${x(nombreCompleto.toUpperCase())}</NOMBRE_RAZON_SOCIAL>` +
      `<CVE_REGIMEN_FISCAL>${x(c.regimenFiscal)}</CVE_REGIMEN_FISCAL><DIRECCION><CALLE>${x(calleSinNumero)}</CALLE>` +
      `<NUMERO_EXTERIOR>${x(numExt)}</NUMERO_EXTERIOR><NUMERO_INTERIOR>${x(numInt)}</NUMERO_INTERIOR>` +
      `<COLONIA>${x(domicilio.colonia.nombre)}</COLONIA><DELEGACION_MCPIO>${x(municipio)}</DELEGACION_MCPIO>` +
      `<ESTADO>${x(domicilio.estado.nombre)}</ESTADO><CVE_ESTADO>${x(domicilio.estado.clave)}</CVE_ESTADO>` +
      `<CVE_COLONIA>${x(domicilio.colonia.clave)}</CVE_COLONIA><CVE_MUNICIPIO>${x(domicilio.municipio.clave.padStart(3, "0"))}</CVE_MUNICIPIO>` +
      `<CODIGO_POSTAL>${x(c.cp)}</CODIGO_POSTAL><LOCALIDAD>${x(municipio)}</LOCALIDAD></DIRECCION></DATOS_FISCALES>`
    : "";

  const xml =
    `<EMISION><SOLICITUD><USUARIO>${x(cfg.usuario)}</USUARIO><PASSWORD>${x(cfg.password)}</PASSWORD>` +
    `<ID_UNIDAD_OPERABLE>${x(cfg.unidadOperable)}</ID_UNIDAD_OPERABLE><NUM_COTIZACION>${x(numero)}</NUM_COTIZACION>` +
    `<FCH_INICIO_VIGENCIA>${fecha(inicio)}</FCH_INICIO_VIGENCIA><FCH_FIN_VIGENCIA>${fecha(fin)}</FCH_FIN_VIGENCIA>` +
    `<FCH_EFECTO_MOVIMIENTO>${fecha(inicio)}</FCH_EFECTO_MOVIMIENTO><FCH_FIN_EFECTO_MOVIMIENTO>${fecha(fin)}</FCH_FIN_EFECTO_MOVIMIENTO>` +
    `<VIA_PAGO>IN</VIA_PAGO><VIA_PAGO_SUCESIVOS>IN</VIA_PAGO_SUCESIVOS><PERIODICIDAD>${PERIODICIDAD[request.formaPago]}</PERIODICIDAD>` +
    `<CVE_MONEDA>MXN</CVE_MONEDA><BAN_RENOVACION_AUTOMATICA>0</BAN_RENOVACION_AUTOMATICA><BAN_URL_IMPRESION>1</BAN_URL_IMPRESION>` +
    `<CVE_FORMA_AJUSTE_IRREGULAR>PR</CVE_FORMA_AJUSTE_IRREGULAR><BAN_CONTRA_IGUAL_CONDUCTOR>0</BAN_CONTRA_IGUAL_CONDUCTOR>` +
    `<BAN_CONTRA_IGUAL_BENEFICIARIO>0</BAN_CONTRA_IGUAL_BENEFICIARIO><BAN_AFECTA_BONO>0</BAN_AFECTA_BONO><OPERACION>E</OPERACION>` +
    `<ELEMENTOS>${elemento("INTERMEDIARIO", cfg.intermediario)}${elemento("PORCENTAJE_COMISION", comision)}` +
    `${elemento("PORCENTAJE_CESION_COMISION", cesion)}</ELEMENTOS></SOLICITUD>` +
    `<AGENTES><AGENTE><COD_INTERMEDIARIO>${x(cfg.intermediario)}</COD_INTERMEDIARIO><ID_PARTICIPANTE>${x(cfg.usuario)}</ID_PARTICIPANTE>` +
    `<CVE_CLASE_INTERMEDIARIO_INFO>A</CVE_CLASE_INTERMEDIARIO_INFO><BAN_INTERMEDIARIO_PRINCIPAL>1</BAN_INTERMEDIARIO_PRINCIPAL>` +
    `<FOLIO>${x(cfg.folioAgente)}</FOLIO><CVE_OFICINA_DIRECCION_AGENCIA>${x(cfg.oficinaAgencia)}</CVE_OFICINA_DIRECCION_AGENCIA>` +
    `<ID_TIPO_BASE_COMISION>PS</ID_TIPO_BASE_COMISION><PCT_COMISION_PRIMA>${comision}</PCT_COMISION_PRIMA>` +
    `<PCT_PARTICIP_COMISION>100</PCT_PARTICIP_COMISION><PCT_CESION_COMISION>0</PCT_CESION_COMISION></AGENTE></AGENTES>` +
    `<VEHICULO><SUB_RAMO>01</SUB_RAMO><TIPO_VEHICULO>${clave.tipo}</TIPO_VEHICULO><MODELO>${request.vehiculo.anio}</MODELO>` +
    `<ARMADORA>${x(clave.armadora)}</ARMADORA><CARROCERIA>${x(clave.carroceria)}</CARROCERIA><VERSION>${x(clave.version)}</VERSION>` +
    `<USO>01</USO>${xmlTipoValor(request)}<PLACAS>${x((v.placas || "S/P").toUpperCase().replace(/[^A-Z0-9/-]/g, "").slice(0, 10))}</PLACAS>` +
    `<ESTADO_CIRCULACION>${x(circulacion.estado.clave)}</ESTADO_CIRCULACION><MOTOR>${x((v.motor || "S/N").slice(0, 20))}</MOTOR>` +
    `<SERIE>${serieLimpia(v.serie)}</SERIE><CODIGO_POSTAL>${x(request.vehiculo.cp)}</CODIGO_POSTAL></VEHICULO>` +
    `<CONTRATANTE><TIPO_PERSONA>F</TIPO_PERSONA><RFC>${x(c.rfc.toUpperCase())}</RFC><NOMBRES>${x(c.nombres)}</NOMBRES>` +
    `<APELLIDO_PATERNO>${x(c.apellidoPaterno)}</APELLIDO_PATERNO><APELLIDO_MATERNO>${x(c.apellidoMaterno)}</APELLIDO_MATERNO>` +
    `<SEXO>${c.genero === "M" ? "F" : "M"}</SEXO><ESTADO_CIVIL>${x(c.estadoCivil)}</ESTADO_CIVIL><OCUPACION>0000</OCUPACION>` +
    `<FCH_NACIMIENTO>${c.fechaNacimiento!.replace(/-/g, "")}</FCH_NACIMIENTO><NACIONALIDAD>MEX</NACIONALIDAD><PAIS_NACIMIENTO>MEX</PAIS_NACIMIENTO>` +
    `<DIRECCION><OPERACION>AL</OPERACION><CVE_TIPO_VIA>${tipoVia(calleSinNumero)}</CVE_TIPO_VIA><CALLE>${x(calleSinNumero)}</CALLE>` +
    `<NUMERO_EXTERIOR>${x(numExt)}</NUMERO_EXTERIOR><NUMERO_INTERIOR>${x(numInt)}</NUMERO_INTERIOR>` +
    `<COLONIA>${x(domicilio.colonia?.nombre ?? c.colonia)}</COLONIA><DELEGACION_MCPIO>${x(municipio)}</DELEGACION_MCPIO>` +
    `<ESTADO>${x(domicilio.estado.clave)}</ESTADO><CODIGO_POSTAL>${x(c.cp)}</CODIGO_POSTAL><PAIS_DOMICILIO>MEX</PAIS_DOMICILIO></DIRECCION>` +
    telefonoXml(soloDigitos(c.celular || c.telefono)) +
    `<CORREOS><CORREO><CORREO_ELECTRONICO>${x(c.email)}</CORREO_ELECTRONICO></CORREO></CORREOS>${datosFiscales}</CONTRATANTE>` +
    `<CONDUCTOR>${mismoConductor ? `<RFC>${x(c.rfc.toUpperCase())}</RFC><NOMBRES>${x(c.nombres)}</NOMBRES><APELLIDO_PATERNO>${x(c.apellidoPaterno)}</APELLIDO_PATERNO><APELLIDO_MATERNO>${x(c.apellidoMaterno)}</APELLIDO_MATERNO>` : ""}<SEXO>${cond.genero === "F" ? "F" : "M"}</SEXO>${mismoConductor ? `<ESTADO_CIVIL>${x(c.estadoCivil)}</ESTADO_CIVIL>` : ""}<FCH_NACIMIENTO>${cond.fechaNacimiento.replace(/-/g, "")}</FCH_NACIMIENTO>` +
    `<EDAD_CONDUCTOR_HABITUAL>${edad(cond.fechaNacimiento)}</EDAD_CONDUCTOR_HABITUAL></CONDUCTOR>` +
    `<PAQUETE><CVE_PAQUETE>${x(paquete.clave)}</CVE_PAQUETE>${coberturasXml(request, request.paquete)}</PAQUETE>` +
    `<IMPORTES><PRIMA_TOTAL>${primaTotal}</PRIMA_TOTAL><IMP_IVA>${concepto(paquete, /^IVA$/)}</IMP_IVA>` +
    `<PRIMA_NETA>${concepto(paquete, /^PRIMA_NETA$/)}</PRIMA_NETA></IMPORTES></EMISION>`;

  guardarXml(`cotizacion-${cot.id}-emision-entrada`, xml);
  let respuesta: string;
  try {
    respuesta = await postGnp("/emisor/emisor/emitir", xml, cfg);
  } catch (err) {
    guardarXml(`cotizacion-${cot.id}-emision-error`, err instanceof Error ? `<ERROR>${escapeXml(err.message)}</ERROR>` : "<ERROR/>");
    throw err;
  }
  guardarXml(`cotizacion-${cot.id}-emision-salida`, respuesta);
  const numeroPoliza = valor(respuesta, "NUM_POLIZA") || valor(respuesta, "NUM__POLIZA");
  if (!numeroPoliza) throw new GnpError(`Respuesta inesperada de GNP al emitir: ${respuesta.slice(0, 200)}`);
  const version = valor(respuesta, "NUM_VERSION") || "0";
  const montos = new Map(
    bloques(respuesta, "CONCEPTO_ECONOMICO").map((b) => [valor(b, "NOMBRE"), Number(valor(b, "MONTO")) || 0]),
  );
  const pdf = await imprimirPolizaGnp(numeroPoliza, version).catch(() => undefined);
  return {
    numeroPoliza,
    version,
    primaNeta: montos.has("PRIMA_NETA")
      ? montos.get("PRIMA_NETA")! + (montos.get("PRIMA_CEDIDA") ?? 0)
      : concepto(paquete, /^PRIMA_NETA$/) + concepto(paquete, /^PRIMA_CEDIDA$/),
    primaTotal: montos.get("TOTAL_PAGAR") || primaTotal,
    pdf,
  };
}
