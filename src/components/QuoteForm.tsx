"use client";

import { useEffect, useState } from "react";
import {
  TIPOS_VALOR,
  TIPO_VALOR_LABEL,
  type CotizacionRequest,
  type TipoCarga,
  type TipoValor,
} from "@/domain/types";
import { ANIOS, FORMAS_PAGO, MARCAS, PAQUETES } from "@/domain/catalogs";
import type { VehiculoQualitas } from "@/lib/qualitas/tarifas";
import type { VehiculoBanorte } from "@/lib/banorte/catalogos";
import type { VehiculoAfirme } from "@/lib/afirme/catalogos";
import type { VehiculoZurich } from "@/lib/zurich/catalogos";
import type { VehiculoHdi } from "@/lib/hdi/catalogos";
import type { VehiculoElPotosi } from "@/lib/elpotosi/catalogos";
import type { VehiculoGs } from "@/lib/gs/catalogos";
import type { VehiculoGnp } from "@/lib/gnp/catalogos";
import { ASEGURADORAS } from "@/insurers/registry";

type AseguradoraCatalogo =
  | "qualitas"
  | "banorte"
  | "afirme"
  | "zurich"
  | "hdi"
  | "elpotosi"
  | "generalseguros"
  | "gnp";

interface Props {
  onCotizar: (request: CotizacionRequest) => void;
  cargando: boolean;
}

// Opción de vehículo normalizada: cada aseguradora tiene su propio catálogo y
// su propia clave, pero en la UI se eligen igual.
interface OpcionVehiculo {
  clave: string;
  etiqueta: string;
  version?: string;
}

const ASEGURADORAS_CATALOGO: AseguradoraCatalogo[] = [
  "qualitas",
  "banorte",
  "afirme",
  "zurich",
  "hdi",
  "elpotosi",
  "generalseguros",
  "gnp",
].filter((id) => ASEGURADORAS.some((a) => a.id === id)) as AseguradoraCatalogo[];

function tokens(texto: string): Set<string> {
  const lista = texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9.]+/g, " ")
    .split(" ")
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter(Boolean);
  const unidos = lista.slice(1).map((t, i) => lista[i] + t);
  return new Set([...lista, ...unidos]);
}

function similitud(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let comunes = 0;
  ta.forEach((t) => {
    if (tb.has(t)) comunes++;
  });
  return comunes / (ta.size + tb.size - comunes);
}

const NO_PARTICULAR =
  /\b(SERV\.?\s?PUB|SERVPUB|SERVICIO PUBLICO|TAXI|TURISTA|TURISTAS|FRONTERIZ|CARGA|COMERCIAL)\w*/;

function masParecida(
  referencia: string,
  opciones: OpcionVehiculo[],
  uso: "PARTICULAR" | "COMERCIAL",
): OpcionVehiculo | undefined {
  const noParticular = (o: OpcionVehiculo) =>
    NO_PARTICULAR.test(
      o.etiqueta.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase(),
    );
  const particulares = opciones.filter((o) => !noParticular(o));
  const candidatas =
    uso === "PARTICULAR" && particulares.length > 0 ? particulares : opciones;
  let mejor: OpcionVehiculo | undefined;
  let mejorScore = 0;
  for (const o of candidatas) {
    const score = similitud(referencia, o.version || o.etiqueta);
    if (score > mejorScore) {
      mejor = o;
      mejorScore = score;
    }
  }
  return mejor;
}

export default function QuoteForm({ onCotizar, cargando }: Props) {
  const [marcas, setMarcas] = useState<string[]>([]);
  const [modelos, setModelos] = useState<string[]>([]);
  const [cargandoModelos, setCargandoModelos] = useState(false);
  const [marca, setMarca] = useState("");
  const [modelo, setModelo] = useState("");
  const [anio, setAnio] = useState<number>(ANIOS[0]);
  const [version, setVersion] = useState("");
  const [uso, setUso] = useState<"PARTICULAR" | "COMERCIAL">("PARTICULAR");
  const [tipoCarga, setTipoCarga] = useState<TipoCarga>("VACIO");
  const [tipoValor, setTipoValor] = useState<TipoValor>("COMERCIAL");
  const [valorAsegurado, setValorAsegurado] = useState("");
  const [fechaFactura, setFechaFactura] = useState("");
  const [cpVehiculo, setCpVehiculo] = useState("");
  const [claveAmis, setClaveAmis] = useState("");

  const [nombre, setNombre] = useState("");
  const [fechaNacimiento, setFechaNacimiento] = useState("");
  const [genero, setGenero] = useState<"M" | "F">("M");
  const [email, setEmail] = useState("");
  const [telefono, setTelefono] = useState("");

  const [formaPago, setFormaPago] = useState(FORMAS_PAGO[0].value);

  const [claveBanorte, setClaveBanorte] = useState("");
  const [claveAfirme, setClaveAfirme] = useState("");
  const [claveZurich, setClaveZurich] = useState("");
  const [claveHdi, setClaveHdi] = useState("");
  const [claveElPotosi, setClaveElPotosi] = useState("");
  const [claveGs, setClaveGs] = useState("");
  const [claveGnp, setClaveGnp] = useState("");

  const [catBuscando, setCatBuscando] = useState<Record<string, boolean>>({});
  const [catAbierto, setCatAbierto] = useState<Record<string, boolean>>({});
  const [catElegido, setCatElegido] = useState<
    Record<string, OpcionVehiculo | undefined>
  >({});
  const [catError, setCatError] = useState<Record<string, string>>({});
  const [catResultados, setCatResultados] = useState<
    Record<string, OpcionVehiculo[]>
  >({});

  useEffect(() => {
    fetch("/api/vehiculos/marcas")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setMarcas(d?.marcas?.length ? d.marcas : Object.keys(MARCAS)))
      .catch(() => setMarcas(Object.keys(MARCAS)));
  }, []);

  useEffect(() => {
    if (!marca) {
      setModelos([]);
      return;
    }
    let vigente = true;
    setCargandoModelos(true);
    const params = new URLSearchParams({ marca, anio: String(anio) });
    fetch(`/api/vehiculos/modelos?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!vigente) return;
        const lista: string[] = d?.modelos ?? [];
        setModelos(lista);
        setModelo((actual) => (lista.includes(actual) ? actual : ""));
      })
      .catch(() => vigente && setModelos([]))
      .finally(() => vigente && setCargandoModelos(false));
    return () => {
      vigente = false;
    };
  }, [marca, anio]);

  async function buscarCatalogo(
    aseguradora: AseguradoraCatalogo,
    nombre: string,
    url: string,
    normalizar: (data: { vehiculos?: unknown[] }) => OpcionVehiculo[],
  ) {
    if (!marca || !modelo) {
      setCatError((e) => ({
        ...e,
        [aseguradora]: "Primero elige la marca y el modelo.",
      }));
      return;
    }
    setCatBuscando((b) => ({ ...b, [aseguradora]: true }));
    setCatError((e) => ({ ...e, [aseguradora]: "" }));
    setCatResultados((r) => ({ ...r, [aseguradora]: [] }));
    asignarClave(aseguradora, undefined);
    try {
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok) {
        setCatError((e) => ({
          ...e,
          [aseguradora]: data.error || "No se pudo consultar el catálogo.",
        }));
        return;
      }
      const opciones = normalizar(data);
      if (opciones.length === 0) {
        setCatError((e) => ({
          ...e,
          [aseguradora]: `Sin coincidencias en el catálogo de ${nombre}.`,
        }));
        return;
      }
      setCatResultados((r) => ({ ...r, [aseguradora]: opciones }));
      const sugerida = version.trim()
        ? masParecida(version, opciones, uso)
        : undefined;
      if (sugerida) {
        asignarClave(aseguradora, sugerida);
        setCatAbierto((a) => ({ ...a, [aseguradora]: false }));
      } else {
        setCatAbierto((a) => ({ ...a, [aseguradora]: true }));
      }
    } catch {
      setCatError((e) => ({
        ...e,
        [aseguradora]: `Error de red al consultar el catálogo de ${nombre}.`,
      }));
    } finally {
      setCatBuscando((b) => ({ ...b, [aseguradora]: false }));
    }
  }

  function buscarQualitas() {
    const params = new URLSearchParams({
      marca,
      tipo: modelo,
      modelo: String(anio),
    });
    return buscarCatalogo(
      "qualitas",
      "Quálitas",
      `/api/qualitas/vehiculos?${params.toString()}`,
      (data) =>
        ((data.vehiculos ?? []) as VehiculoQualitas[]).map((v) => ({
          clave: v.claveAmis,
          etiqueta: `${v.marcaLarga || v.marca} ${v.tipo} ${v.version} (${v.modelo})`,
          version: v.version,
        })),
    );
  }

  function buscarBanorte() {
    const params = new URLSearchParams({
      marca,
      submarca: modelo,
      anio: String(anio),
    });
    return buscarCatalogo(
      "banorte",
      "Banorte",
      `/api/banorte/vehiculos?${params.toString()}`,
      (data) =>
        ((data.vehiculos ?? []) as VehiculoBanorte[]).map((v) => ({
          clave: v.claveBanorte,
          etiqueta: `${v.marca} ${v.submarca} ${v.descripcion} (${v.anio})`,
          version: v.descripcion,
        })),
    );
  }

  function buscarAfirme() {
    const params = new URLSearchParams({
      marca,
      submarca: modelo,
      anio: String(anio),
    });
    return buscarCatalogo(
      "afirme",
      "Afirme",
      `/api/afirme/vehiculos?${params.toString()}`,
      (data) =>
        ((data.vehiculos ?? []) as VehiculoAfirme[]).map((v) => ({
          clave: v.idEstilo,
          etiqueta: `${v.descripcion} (${v.anio})`,
          version: v.descripcion,
        })),
    );
  }

  function buscarZurich() {
    const params = new URLSearchParams({
      marca,
      submarca: modelo,
      anio: String(anio),
    });
    return buscarCatalogo(
      "zurich",
      "Zurich",
      `/api/zurich/vehiculos?${params.toString()}`,
      (data) =>
        ((data.vehiculos ?? []) as VehiculoZurich[]).map((v) => ({
          clave: v.claveZurich,
          etiqueta: `${v.marca} ${v.descripcion} (${v.anio})`,
          version: v.descripcion,
        })),
    );
  }

  function buscarHdi() {
    const params = new URLSearchParams({
      marca,
      submarca: modelo,
      anio: String(anio),
    });
    return buscarCatalogo(
      "hdi",
      "HDI",
      `/api/hdi/vehiculos?${params.toString()}`,
      (data) =>
        ((data.vehiculos ?? []) as VehiculoHdi[]).map((v) => ({
          clave: v.claveHdi,
          etiqueta: `${v.marca} ${v.submarca} ${v.descripcion} (${v.anio})`,
          version: v.descripcion,
        })),
    );
  }

  function buscarElPotosi() {
    const params = new URLSearchParams({
      marca,
      submarca: modelo,
      anio: String(anio),
    });
    return buscarCatalogo(
      "elpotosi",
      "El Potosí",
      `/api/elpotosi/vehiculos?${params.toString()}`,
      (data) =>
        ((data.vehiculos ?? []) as VehiculoElPotosi[]).map((v) => ({
          clave: v.claveElPotosi,
          etiqueta: `${v.marca} ${v.submarca} ${v.descripcion} (${v.anio})`,
          version: v.descripcion,
        })),
    );
  }

  function asignarClave(
    aseguradora: AseguradoraCatalogo,
    v: OpcionVehiculo | undefined,
  ) {
    const clave = v?.clave ?? "";
    if (aseguradora === "qualitas") setClaveAmis(clave);
    else if (aseguradora === "banorte") setClaveBanorte(clave);
    else if (aseguradora === "afirme") setClaveAfirme(clave);
    else if (aseguradora === "zurich") setClaveZurich(clave);
    else if (aseguradora === "hdi") setClaveHdi(clave);
    else if (aseguradora === "elpotosi") setClaveElPotosi(clave);
    else if (aseguradora === "gnp") setClaveGnp(clave);
    else setClaveGs(clave);
    setCatElegido((el) => ({ ...el, [aseguradora]: v }));
  }

  function limpiarClaves() {
    ASEGURADORAS_CATALOGO.forEach((id) => asignarClave(id, undefined));
    setCatResultados({});
    setCatAbierto({});
    setCatError({});
  }

  function buscarGs() {
    const params = new URLSearchParams({
      marca,
      submarca: modelo,
      anio: String(anio),
    });
    return buscarCatalogo(
      "generalseguros",
      "General de Seguros",
      `/api/gs/vehiculos?${params.toString()}`,
      (data) =>
        ((data.vehiculos ?? []) as VehiculoGs[]).map((v) => ({
          clave: v.claveGs,
          etiqueta: `${v.marca} ${v.submarca} ${v.descripcion} (${v.anio})`,
          version: v.descripcion,
        })),
    );
  }

  function buscarGnp() {
    const params = new URLSearchParams({
      marca,
      submarca: modelo,
      anio: String(anio),
    });
    return buscarCatalogo(
      "gnp",
      "GNP",
      `/api/gnp/vehiculos?${params.toString()}`,
      (data) =>
        ((data.vehiculos ?? []) as VehiculoGnp[]).map((v) => ({
          clave: v.claveGnp,
          etiqueta: `${v.descripcion} (${v.anio})`,
          version: v.descripcion,
        })),
    );
  }

  function elegirVehiculo(aseguradora: AseguradoraCatalogo, v: OpcionVehiculo) {
    asignarClave(aseguradora, v);
    if (v.version) setVersion(v.version);
    setCatAbierto((a) => ({ ...a, [aseguradora]: false }));
  }

  const buscando = Object.values(catBuscando).some(Boolean);

  function buscarEnTodas() {
    const buscadores: Record<AseguradoraCatalogo, () => Promise<void>> = {
      qualitas: buscarQualitas,
      banorte: buscarBanorte,
      afirme: buscarAfirme,
      zurich: buscarZurich,
      hdi: buscarHdi,
      elpotosi: buscarElPotosi,
      generalseguros: buscarGs,
      gnp: buscarGnp,
    };
    return Promise.all(ASEGURADORAS_CATALOGO.map((id) => buscadores[id]()));
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const request: CotizacionRequest = {
      vehiculo: {
        marca,
        modelo,
        anio,
        version,
        uso,
        tipoCarga: uso === "COMERCIAL" ? tipoCarga : undefined,
        tipoValor: tipoValor === "COMERCIAL" ? undefined : tipoValor,
        valorAsegurado:
          tipoValor !== "COMERCIAL" && valorAsegurado ? Number(valorAsegurado) : undefined,
        fechaFactura: tipoValor === "FACTURA" && fechaFactura ? fechaFactura : undefined,
        cp: cpVehiculo,
        claveAmis: claveAmis.trim() || undefined,
        claveBanorte: claveBanorte.trim() || undefined,
        claveAfirme: claveAfirme.trim() || undefined,
        claveZurich: claveZurich.trim() || undefined,
        claveHdi: claveHdi.trim() || undefined,
        claveElPotosi: claveElPotosi.trim() || undefined,
        claveGs: claveGs.trim() || undefined,
        claveGnp: claveGnp.trim() || undefined,
      },
      conductor: {
        nombre,
        fechaNacimiento,
        genero,
        cp: cpVehiculo,
        email: email || undefined,
        telefono: telefono || undefined,
      },
      paquete: "AMPLIA",
      paquetes: PAQUETES.map((p) => p.value),
      formaPago,
    };
    onCotizar(request);
  }

  const inputCls =
    "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-200";
  const labelCls = "mb-1 block text-xs font-medium text-slate-600";

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <section>
        <p className="mb-4 text-xs text-slate-500">
          <span className="text-red-600">*</span> Datos obligatorios para cotizar
        </p>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-sky-700">
          Datos del vehículo
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className={labelCls}>
              Marca
              <span className="ml-0.5 text-red-600" aria-hidden="true">*</span>
            </label>
            <select
              className={inputCls}
              value={marca}
              required
              onChange={(e) => {
                setMarca(e.target.value);
                setModelo("");
                limpiarClaves();
              }}
            >
              <option value="" disabled>
                {marcas.length ? "Selecciona la marca" : "Cargando marcas…"}
              </option>
              {marcas.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>
              Año
              <span className="ml-0.5 text-red-600" aria-hidden="true">*</span>
            </label>
            <select
              className={inputCls}
              value={anio}
              onChange={(e) => {
                setAnio(Number(e.target.value));
                limpiarClaves();
              }}
            >
              {ANIOS.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>
              Modelo / Línea
              <span className="ml-0.5 text-red-600" aria-hidden="true">*</span>
            </label>
            {marca && !cargandoModelos && modelos.length === 0 ? (
              <input
                className={inputCls}
                value={modelo}
                required
                placeholder="Escribe el modelo"
                onChange={(e) => {
                  setModelo(e.target.value);
                  limpiarClaves();
                }}
              />
            ) : (
              <select
                className={inputCls}
                value={modelo}
                required
                disabled={!marca || cargandoModelos}
                onChange={(e) => {
                  setModelo(e.target.value);
                  limpiarClaves();
                }}
              >
                <option value="" disabled>
                  {!marca
                    ? "Primero elige la marca"
                    : cargandoModelos
                      ? "Cargando modelos…"
                      : "Selecciona el modelo"}
                </option>
                {modelos.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            )}
          </div>
          <div>
            <label className={labelCls}>Versión</label>
            <input
              className={inputCls}
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              placeholder="Ej. Sense TM"
            />
          </div>
          <div>
            <label className={labelCls}>
              Uso
              <span className="ml-0.5 text-red-600" aria-hidden="true">*</span>
            </label>
            <select
              className={inputCls}
              value={uso}
              onChange={(e) =>
                setUso(e.target.value as "PARTICULAR" | "COMERCIAL")
              }
            >
              <option value="PARTICULAR">Particular</option>
              <option value="COMERCIAL">Comercial</option>
            </select>
          </div>
          {uso === "COMERCIAL" && (
            <div>
              <label className={labelCls}>Carga</label>
              <select
                className={inputCls}
                value={tipoCarga}
                onChange={(e) => setTipoCarga(e.target.value as TipoCarga)}
              >
                <option value="VACIO">Viaja vacío</option>
                <option value="A">Riesgo A (ej. abarrotes)</option>
                <option value="B">Riesgo B (ej. madera)</option>
              </select>
            </div>
          )}
          <div>
            <label className={labelCls}>Tipo de valor</label>
            <select
              className={inputCls}
              value={tipoValor}
              onChange={(e) => setTipoValor(e.target.value as TipoValor)}
            >
              {TIPOS_VALOR.map((t) => (
                <option key={t} value={t}>
                  {TIPO_VALOR_LABEL[t]}
                </option>
              ))}
            </select>
          </div>
          {tipoValor !== "COMERCIAL" && (
            <div>
              <label className={labelCls}>{TIPO_VALOR_LABEL[tipoValor]} (MXN)</label>
              <input
                className={inputCls}
                value={valorAsegurado}
                onChange={(e) =>
                  setValorAsegurado(e.target.value.split(".")[0].replace(/[^0-9]/g, ""))
                }
                inputMode="numeric"
                required
                pattern="[1-9][0-9]{4,7}"
                title="Entre $10,000 y $20,000,000"
                placeholder={tipoValor === "FACTURA" ? "Monto de la factura" : "Monto convenido"}
              />
            </div>
          )}
          {tipoValor === "FACTURA" && (
            <div>
              <label className={labelCls}>Fecha de la factura</label>
              <input
                type="date"
                className={inputCls}
                value={fechaFactura}
                onChange={(e) => setFechaFactura(e.target.value)}
                required
              />
            </div>
          )}
        </div>

        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-amber-800">
              Claves del vehículo por aseguradora
            </p>
            <button
              type="button"
              onClick={buscarEnTodas}
              disabled={buscando}
              className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-amber-700 disabled:opacity-60"
            >
              {buscando ? "Buscando…" : "Buscar en todas"}
            </button>
          </div>
          <p className="mt-1 text-[11px] text-amber-700">
            Cada aseguradora identifica el vehículo con su propia clave y la
            necesita para cotizar en real. Busca en su catálogo y elige la
            versión: la clave se llena sola. Con &quot;Buscar en todas&quot; se
            preselecciona en cada aseguradora la versión más parecida a la
            capturada; revísala y cámbiala si no corresponde. Si la clave queda
            vacía, esa aseguradora se cotiza de forma simulada.
          </p>

          <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-4">
            {(
              [
                {
                  id: "qualitas" as const,
                  etiqueta: "Quálitas (ClaveAmis)",
                  valor: claveAmis,
                  onChange: (v: string) =>
                    setClaveAmis(v.replace(/[^0-9]/g, "").slice(0, 6)),
                  placeholder: "Ej. 00465",
                  buscar: buscarQualitas,
                },
                {
                  id: "banorte" as const,
                  etiqueta: "Banorte (claveBanorte)",
                  valor: claveBanorte,
                  onChange: (v: string) =>
                    setClaveBanorte(v.toUpperCase().slice(0, 10)),
                  placeholder: "Ej. NI370",
                  buscar: buscarBanorte,
                },
                {
                  id: "afirme" as const,
                  etiqueta: "Afirme (idEstilo)",
                  valor: claveAfirme,
                  onChange: (v: string) =>
                    setClaveAfirme(v.replace(/[^0-9]/g, "").slice(0, 8)),
                  placeholder: "Ej. 109931",
                  buscar: buscarAfirme,
                },
                {
                  id: "zurich" as const,
                  etiqueta: "Zurich (clave Zurich)",
                  valor: claveZurich,
                  onChange: (v: string) =>
                    setClaveZurich(
                      v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8),
                    ),
                  placeholder: "Ej. 098C6954",
                  buscar: buscarZurich,
                },
                {
                  id: "hdi" as const,
                  etiqueta: "HDI (clave HDI)",
                  valor: claveHdi,
                  onChange: (v: string) =>
                    setClaveHdi(v.replace(/[\u0000-\u001f]/g, "").slice(0, 200)),
                  placeholder: "Usa el buscador del catálogo HDI",
                  buscar: buscarHdi,
                },
                {
                  id: "elpotosi" as const,
                  etiqueta: "El Potosí (clave El Potosí)",
                  valor: claveElPotosi,
                  onChange: (v: string) =>
                    setClaveElPotosi(
                      v.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20),
                    ),
                  placeholder: "Ej. AUT-120-001-07",
                  buscar: buscarElPotosi,
                },
                {
                  id: "generalseguros" as const,
                  etiqueta: "General de Seguros (claveGs)",
                  valor: claveGs,
                  onChange: (v: string) =>
                    setClaveGs(v.replace(/[^0-9]/g, "").slice(0, 10)),
                  placeholder: "Ej. 10598",
                  buscar: buscarGs,
                },
                {
                  id: "gnp" as const,
                  etiqueta: "GNP (clave GNP)",
                  valor: claveGnp,
                  onChange: (v: string) =>
                    setClaveGnp(v.toUpperCase().replace(/[^A-Z0-9|]/g, "").slice(0, 20)),
                  placeholder: "Ej. AUT|NI|38|27",
                  buscar: buscarGnp,
                },
              ] as const
            ).filter((c) => ASEGURADORAS_CATALOGO.includes(c.id)).map((c) => (
              <div key={c.id}>
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-amber-900">
                    {c.etiqueta}
                  </label>
                  <button
                    type="button"
                    onClick={c.buscar}
                    disabled={catBuscando[c.id]}
                    className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-800 shadow-sm transition hover:bg-amber-100 disabled:opacity-60"
                  >
                    {catBuscando[c.id] ? "Buscando…" : "Buscar en catálogo"}
                  </button>
                </div>
                <input
                  className={`${inputCls} mt-2`}
                  value={c.valor}
                  onChange={(e) => c.onChange(e.target.value)}
                  placeholder={c.placeholder}
                />
                {catError[c.id] && (
                  <p className="mt-2 text-xs text-rose-600">{catError[c.id]}</p>
                )}
                {catElegido[c.id] && catElegido[c.id]?.clave === c.valor && (
                  <div className="mt-2 flex items-start justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs">
                    <span className="text-slate-700">
                      <span className="font-medium text-amber-800">
                        Versión:{" "}
                      </span>
                      {catElegido[c.id]?.etiqueta}
                    </span>
                    {(catResultados[c.id]?.length ?? 0) > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setCatAbierto((a) => ({ ...a, [c.id]: !a[c.id] }))
                        }
                        className="shrink-0 font-medium text-amber-700 underline hover:text-amber-900"
                      >
                        {catAbierto[c.id] ? "Cerrar" : "Cambiar"}
                      </button>
                    )}
                  </div>
                )}
                {catAbierto[c.id] && (catResultados[c.id]?.length ?? 0) > 0 && (
                  <ul className="mt-2 max-h-48 divide-y divide-amber-100 overflow-auto rounded-lg border border-amber-200 bg-white">
                    {catResultados[c.id].map((v) => (
                      <li key={`${v.clave}-${v.etiqueta}`}>
                        <button
                          type="button"
                          onClick={() => elegirVehiculo(c.id, v)}
                          className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs hover:bg-amber-50 ${
                            catElegido[c.id]?.clave === v.clave
                              ? "bg-amber-100"
                              : ""
                          }`}
                        >
                          <span className="text-slate-700">{v.etiqueta}</span>
                          <span className="shrink-0 font-mono text-amber-700">
                            {v.clave}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-sky-700">
          Datos del conductor
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className={labelCls}>Nombre</label>
            <input
              className={inputCls}
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              placeholder="Nombre del asegurado"
            />
          </div>
          <div>
            <label className={labelCls}>
              Fecha de nacimiento
              <span className="ml-0.5 text-red-600" aria-hidden="true">*</span>
            </label>
            <input
              type="date"
              className={inputCls}
              value={fechaNacimiento}
              onChange={(e) => setFechaNacimiento(e.target.value)}
              required
            />
          </div>
          <div>
            <label className={labelCls}>
              Género
              <span className="ml-0.5 text-red-600" aria-hidden="true">*</span>
            </label>
            <select
              className={inputCls}
              value={genero}
              onChange={(e) => setGenero(e.target.value as "M" | "F")}
            >
              <option value="M">Masculino</option>
              <option value="F">Femenino</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>
              Código postal
              <span className="ml-0.5 text-red-600" aria-hidden="true">*</span>
            </label>
            <input
              className={inputCls}
              value={cpVehiculo}
              onChange={(e) =>
                setCpVehiculo(e.target.value.replace(/[^0-9]/g, "").slice(0, 5))
              }
              inputMode="numeric"
              placeholder="Ej. 64000"
              required
            />
          </div>
          <div>
            <label className={labelCls}>Correo (opcional)</label>
            <input
              type="email"
              className={inputCls}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="cliente@correo.com"
            />
          </div>
          <div>
            <label className={labelCls}>Teléfono (opcional)</label>
            <input
              className={inputCls}
              value={telefono}
              onChange={(e) => setTelefono(e.target.value)}
              inputMode="tel"
              placeholder="10 dígitos"
            />
          </div>
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-sky-700">
          Cobertura y pago
        </h2>
        <p className="mb-3 text-xs text-slate-500">
          Se cotizan los paquetes Amplia Plus, Amplia, Limitada y Básica con
          todas las aseguradoras. El descuento por aseguradora se ajusta en el
          comparativo.
        </p>
        <div className="max-w-xs">
          <label className={labelCls}>
              Forma de pago
              <span className="ml-0.5 text-red-600" aria-hidden="true">*</span>
            </label>
          <select
            className={inputCls}
            value={formaPago}
            onChange={(e) =>
              setFormaPago(e.target.value as typeof formaPago)
            }
          >
            {FORMAS_PAGO.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
      </section>

      <button
        type="submit"
        disabled={cargando}
        className="w-full rounded-xl bg-sky-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
      >
        {cargando ? "Cotizando…" : "Cotizar con todas las aseguradoras"}
      </button>
    </form>
  );
}
