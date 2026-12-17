// Portal de agentes Banorte (Espacio Banorte): API JSON que usa la propia
// página. Solo consultas: pólizas de autos del agente y sus recibos.

const BASE = "https://www.espaciobanorte.com/portal/";
const POR_PAGINA = 100;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

export interface PolizaPortalBanorte {
  numero: string;
  ramo: string;
  subramo: string;
  modulo: string;
  inciso: string;
  numeroOficina: string;
  idepol: string;
  sistema: string;
  claveSolicitud: string | null;
  nombreContratante: string | null;
  // DD/MM/YYYY
  fechaInicioVigencia: string | null;
  fechaFinVigencia: string | null;
}

export interface ReciboPortalBanorte {
  numeroRecibo: string;
  // COB cobrado, ACT pendiente, CAN cancelado, PAG pagada (sin importe).
  estatus: string;
  importe: string;
  // YYYY-MM-DD
  fechaInicioVigencia?: string;
  fechaLimitePago?: string;
}

export interface DetallePolizaBanorte {
  numero: string;
  estatus: string;
  formaPago: string;
  nombreContratante: string;
  primaNeta: string;
  primaTotal: string;
  fechaInicioVigencia: string;
  fechaFinVigencia: string;
  recibos?: { recibos?: ReciboPortalBanorte[] };
}

export function portalBanorteConfigurado(): boolean {
  return Boolean(process.env.BANORTE_PORTAL_USUARIO && process.env.BANORTE_PORTAL_PASSWORD);
}

export function fechaBanorte(texto: string | null | undefined): string | null {
  const m = (texto ?? "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
}

export class PortalBanorte {
  private readonly cookies = new Map<string, string>();

  private constructor() {}

  // Un solo intento por corrida: el portal cuenta intentos fallidos.
  static async entrar(): Promise<PortalBanorte> {
    const portal = new PortalBanorte();
    await portal.pedir("ngPortal/");
    const r = await portal.pedir("j_spring_security_check", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json, text/plain, */*" },
      body:
        `j_username=${encodeURIComponent(process.env.BANORTE_PORTAL_USUARIO ?? "")}` +
        `&j_password=${encodeURIComponent(process.env.BANORTE_PORTAL_PASSWORD ?? "")}`,
    });
    const j = (await r.json().catch(() => null)) as { isAuthenticated?: boolean; message?: string } | null;
    if (!j?.isAuthenticated) {
      throw new Error(`El portal de Banorte rechazó el acceso: ${j?.message || `HTTP ${r.status}`}`);
    }
    return portal;
  }

  private async pedir(ruta: string, init: RequestInit = {}): Promise<Response> {
    const r = await fetch(BASE + ruta, {
      ...init,
      redirect: "manual",
      headers: {
        "user-agent": UA,
        cookie: Array.from(this.cookies, ([k, v]) => `${k}=${v}`).join("; "),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    for (const c of r.headers.getSetCookie()) {
      const par = c.split(";")[0];
      const i = par.indexOf("=");
      if (i > 0) this.cookies.set(par.slice(0, i).trim(), par.slice(i + 1));
    }
    return r;
  }

  private async json<T>(ruta: string): Promise<T> {
    const r = await this.pedir("v/" + ruta, {
      headers: { "content-type": "application/json", accept: "application/json" },
    });
    if (!r.ok) throw new Error(`Portal Banorte ${ruta.split("?")[0]}: HTTP ${r.status}`);
    return (await r.json()) as T;
  }

  // Pólizas de autos (cada renovación es un módulo distinto del mismo número).
  async polizasAutos(): Promise<PolizaPortalBanorte[]> {
    const todas: PolizaPortalBanorte[] = [];
    for (let pagina = 1; ; pagina++) {
      const j = await this.json<{ datos?: PolizaPortalBanorte[]; total?: number }>(
        `polizas/busqueda?criteriosAutos.ramo=70&page=${pagina}&rows=${POR_PAGINA}`,
      );
      todas.push(...(j.datos ?? []));
      if (!j.datos?.length || pagina >= (j.total ?? 0)) return todas;
    }
  }

  async detalle(p: PolizaPortalBanorte): Promise<DetallePolizaBanorte> {
    const q = new URLSearchParams({ numeroPoliza: p.numero });
    const extra: [string, string | null][] = [
      ["ramo", p.ramo],
      ["subramo", p.subramo],
      ["oficina", p.numeroOficina],
      ["modulo", p.modulo],
      ["inciso", p.inciso],
      ["claveSolicitud", p.claveSolicitud],
      ["idepol", p.idepol],
      ["sistema", p.sistema],
    ];
    for (const [k, v] of extra) if (v) q.set(k, v);
    const j = await this.json<{ poliza?: DetallePolizaBanorte }>(`polizas/detalle?${q}`);
    if (!j.poliza) throw new Error(`El portal de Banorte no regresó el detalle de la póliza ${p.numero}.`);
    return j.poliza;
  }
}
