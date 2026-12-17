"use client";

import { useEffect, useState } from "react";
import type { Contratante } from "@/lib/cotizaciones";

// Datos del cliente y del CFDI que El Potosí, Afirme, Banorte y GNP piden para emitir.
const inputCls =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-100 disabled:bg-slate-100";
const labelCls = "mb-1 block text-xs font-medium text-slate-600";

const REGIMENES = [
  ["605", "605 Sueldos y salarios"],
  ["606", "606 Arrendamiento"],
  ["612", "612 Personas físicas con actividades empresariales y profesionales"],
  ["616", "616 Sin obligaciones fiscales"],
  ["621", "621 Incorporación fiscal"],
  ["625", "625 Plataformas tecnológicas"],
  ["626", "626 Régimen simplificado de confianza"],
  ["601", "601 General de ley personas morales"],
  ["603", "603 Personas morales con fines no lucrativos"],
].map(([id, nombre]) => ({ id, nombre }));
const USOS_CFDI = [
  ["G03", "G03 Gastos en general"],
  ["S01", "S01 Sin efectos fiscales"],
].map(([id, nombre]) => ({ id, nombre }));

type Campo = keyof Contratante;

export default function DatosElPotosi({
  aseguradora = "El Potosí",
  contratante,
  onChange,
  disabled,
}: {
  aseguradora?: "El Potosí" | "Afirme" | "Banorte" | "GNP";
  contratante: Contratante;
  onChange: (c: Contratante) => void;
  disabled?: boolean;
}) {
  const fisica = contratante.tipoPersona === "FISICA";
  const esGnp = aseguradora === "GNP";
  const cp = esGnp && /^\d{5}$/.test(contratante.cp) ? contratante.cp : "";
  const [coloniasGnp, setColoniasGnp] = useState<{ id: string; nombre: string }[]>([]);
  const [errorGnp, setErrorGnp] = useState<string | null>(null);

  // GNP nombra algunas colonias distinto que SEPOMEX: para emitir se elige la de su catálogo.
  useEffect(() => {
    let vigente = true;
    setColoniasGnp([]);
    setErrorGnp(null);
    if (!cp) return;
    fetch(`/api/gnp/colonias?cp=${cp}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? "No se pudieron cargar las colonias de GNP.");
        if (vigente) setColoniasGnp(data.colonias ?? []);
      })
      .catch((e) => vigente && setErrorGnp(e instanceof Error ? e.message : "Error inesperado."));
    return () => {
      vigente = false;
    };
  }, [cp]);

  useEffect(() => {
    if (!coloniasGnp.length || contratante.gnpColonia || !contratante.colonia) return;
    const normal = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();
    const igual = coloniasGnp.find((c) => normal(c.nombre) === normal(contratante.colonia));
    if (igual) onChange({ ...contratante, gnpColonia: igual.id });
  }, [coloniasGnp, contratante, onChange]);
  const set = (campo: Campo, valor: string) => {
    const c = { ...contratante, [campo]: valor };
    if (c.tipoPersona === "FISICA" && ["nombres", "apellidoPaterno", "apellidoMaterno"].includes(campo))
      c.nombre = [c.nombres, c.apellidoPaterno, c.apellidoMaterno].map((s) => s?.trim()).filter(Boolean).join(" ");
    onChange(c);
  };
  const etiqueta = (texto: string, obligatorio = true) => (
    <label className={labelCls}>
      {texto}
      {obligatorio && <span className="ml-0.5 text-red-600" aria-hidden="true">*</span>}
    </label>
  );
  const texto = (campo: Campo, label: string, obligatorio = true, extra: Partial<JSX.IntrinsicElements["input"]> = {}) => (
    <div key={campo}>
      {etiqueta(label, obligatorio)}
      <input
        className={inputCls}
        value={String(contratante[campo] ?? "")}
        disabled={disabled}
        onChange={(e) => set(campo, e.target.value)}
        {...extra}
      />
    </div>
  );
  const afirme = aseguradora !== "El Potosí";
  const lista = (campo: Campo, label: string, opciones: { id: string; nombre: string }[], obligatorio = true) => (
    <div key={campo}>
      {etiqueta(label, obligatorio)}
      <select
        className={inputCls}
        value={String(contratante[campo] ?? "")}
        disabled={disabled}
        onChange={(e) => set(campo, e.target.value)}
      >
        <option value="">Selecciona</option>
        {opciones.map((o) => (
          <option key={o.id} value={o.id}>
            {o.nombre}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <div className="space-y-3 rounded-xl border border-sky-100 bg-sky-50/40 p-4">
      <div>
        <h3 className="text-sm font-semibold text-slate-800">Datos para emitir ({aseguradora})</h3>
        <p className="text-xs text-slate-500">
          {aseguradora} da de alta al cliente y factura con estos datos. Deben ser los datos reales del asegurado.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {fisica && texto("nombres", "Nombre(s)", true, { maxLength: 100 })}
        {fisica && texto("apellidoPaterno", "Apellido paterno", true, { maxLength: 60 })}
        {fisica && texto("apellidoMaterno", "Apellido materno", false, { maxLength: 60 })}
        {texto("fechaNacimiento", fisica ? "Fecha de nacimiento" : "Fecha de constitución", true, { type: "date" })}
        {texto("numExterior", "Número exterior", true, { maxLength: 20 })}
        {texto("numInterior", "Número interior", false, { maxLength: 20 })}
        {texto("celular", "Celular", !contratante.telefono, { maxLength: 20, inputMode: "tel" })}
        {afirme && fisica && lista("genero", "Género", [{ id: "H", nombre: "Hombre" }, { id: "M", nombre: "Mujer" }])}
        {afirme && fisica && lista("estadoCivil", "Estado civil", [
          { id: "S", nombre: "Soltero(a)" },
          { id: "C", nombre: "Casado(a)" },
          { id: "D", nombre: "Divorciado(a)" },
          { id: "V", nombre: "Viudo(a)" },
        ])}
        {esGnp &&
          (cp ? (
            lista("gnpColonia", "Colonia (catálogo de GNP)", coloniasGnp)
          ) : (
            <p key="gnpColonia" className="text-xs text-slate-500">Captura el código postal para elegir la colonia de GNP.</p>
          ))}
        {lista("regimenFiscal", "Régimen fiscal", REGIMENES, !afirme || esGnp)}
        {lista("usoCfdi", "Uso del CFDI", USOS_CFDI, !afirme)}
      </div>
      {errorGnp && <p className="text-xs text-red-600">{errorGnp}</p>}
    </div>
  );
}
