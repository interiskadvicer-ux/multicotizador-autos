// General de Seguros: portal de agentes (Azure B2C + Oficina GS). El portal
// está detrás de Imperva, que exige un navegador real; se usa Chromium sin
// interfaz. Consultas → Pagado exporta un CSV con los recibos pagados en un
// rango de fechas.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";

const LOGIN =
  "https://gsegurosb2c.b2clogin.com/7f9df6de-6a9e-4020-bae4-a7b660fa1c11/oauth2/v2.0/authorize" +
  "?p=B2C_1_Sing_Ova&nonce=defaultNonce&scope=openid&response_type=code" +
  "&client_id=2b3a892c-9579-45d3-bcd3-465d126f207e" +
  "&redirect_uri=https%3A%2F%2Fgswas.com.mx%2FOficinaGS%2Fagentes";
// Menú "Consultas → Pagado" de la Oficina GS.
const MENU_PAGADO = "menu=52&";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export interface PagoPortalGs {
  sucursal: string;
  ramo: string;
  poliza: string;
  endoso: number;
  recibo: string;
  cliente: string;
  primaTotal: number;
  vigenciaInicio: string | null;
  vigenciaFin: string | null;
  fechaPago: string | null;
}

export function portalGsConfigurado(): boolean {
  return Boolean(process.env.GS_PORTAL_USUARIO && process.env.GS_PORTAL_PASSWORD);
}

// "19/1/2026" → "2026-01-19".
export function fechaGs(texto: string): string | null {
  const m = texto.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
}

const fechaPortal = (iso: string) => {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
};

const importe = (t: string) => Number(t.replace(/,/g, "")) || 0;

function filasCsv(texto: string): string[][] {
  const filas: string[][] = [];
  for (const linea of texto.split(/\r?\n/)) {
    if (!linea.trim()) continue;
    filas.push(Array.from(linea.matchAll(/"((?:[^"]|"")*)"/g)).map((m) => m[1].replace(/""/g, '"').trim()));
  }
  return filas;
}

export function parsearPagadoCsv(texto: string): PagoPortalGs[] {
  const [encabezado, ...filas] = filasCsv(texto);
  if (!encabezado) return [];
  const col = (nombre: string) => {
    const i = encabezado.indexOf(nombre);
    if (i < 0) throw new Error(`El CSV de pagados de General de Seguros no trae la columna "${nombre}".`);
    return i;
  };
  const c = {
    suc: col("Suc."), ramo: col("Ramo"), poliza: col("Póliza"), endoso: col("Endoso"),
    rec: col("Rec."), cliente: col("Cliente"), total: col("Total"), inicio: col("Inicio"),
    fin: col("Término"), pagado: col("Pagado"),
  };
  return filas.map((f) => ({
    sucursal: f[c.suc],
    ramo: f[c.ramo],
    poliza: f[c.poliza],
    endoso: Number(f[c.endoso]) || 0,
    recibo: f[c.rec],
    cliente: f[c.cliente],
    primaTotal: importe(f[c.total]),
    vigenciaInicio: fechaGs(f[c.inicio]),
    vigenciaFin: fechaGs(f[c.fin]),
    fechaPago: fechaGs(f[c.pagado]),
  }));
}

async function capturarFecha(pg: Page, nombre: string, iso: string) {
  const campo = pg.locator(`input[name='${nombre}']`);
  await campo.click();
  await campo.press("Control+a");
  await campo.type(fechaPortal(iso));
  await campo.press("Tab");
  if ((await campo.inputValue()) !== fechaPortal(iso)) {
    throw new Error(`El portal de General de Seguros no aceptó la fecha ${fechaPortal(iso)}.`);
  }
}

// Recibos pagados entre `desde` y `hasta` (yyyy-mm-dd, por fecha de pago).
export async function pagosPortalGs(desde: string, hasta: string): Promise<PagoPortalGs[]> {
  const libs = process.env.GS_PORTAL_LIBS;
  const navegador = await chromium.launch({
    headless: true,
    executablePath: process.env.GS_PORTAL_CHROMIUM || undefined,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
    env: libs ? { ...process.env, LD_LIBRARY_PATH: libs } : undefined,
  });
  try {
    const pg = await navegador.newPage({ userAgent: UA, acceptDownloads: true });
    pg.setDefaultTimeout(60_000);
    await pg.goto(LOGIN, { waitUntil: "domcontentloaded" });
    await pg.fill("#email", process.env.GS_PORTAL_USUARIO ?? "");
    await pg.fill("#password", process.env.GS_PORTAL_PASSWORD ?? "");
    await pg.click("#next");
    try {
      await pg.waitForURL("**/OficinaGS/agentes**");
    } catch {
      const aviso = (await pg.locator(".error:visible").allInnerTexts()).join(" ").trim();
      throw new Error(`General de Seguros rechazó el acceso al portal${aviso ? `: ${aviso}` : "."}`);
    }
    const liga = await pg
      .waitForFunction(
        (menu) => Array.from(document.querySelectorAll("a")).map((a) => a.href).find((h) => h.includes(menu)),
        MENU_PAGADO,
      )
      .then((h) => h.jsonValue() as Promise<string>);
    await pg.goto(liga, { waitUntil: "networkidle" });
    await capturarFecha(pg, "frmPagado:fechaInicio_input", desde);
    await capturarFecha(pg, "frmPagado:fechaTermino_input", hasta);
    await pg.keyboard.press("Escape");
    await pg.locator("button[name='frmPagado:ajax']").click();
    await pg.waitForLoadState("networkidle");
    const descarga = pg.waitForEvent("download");
    await pg.locator("input[name='frmPagado:exportExcel']").click();
    const archivo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gs-")), "pagado.csv");
    await (await descarga).saveAs(archivo);
    const texto = new TextDecoder("latin1").decode(fs.readFileSync(archivo));
    fs.rmSync(path.dirname(archivo), { recursive: true, force: true });
    return parsearPagadoCsv(texto);
  } finally {
    await navegador.close();
  }
}
