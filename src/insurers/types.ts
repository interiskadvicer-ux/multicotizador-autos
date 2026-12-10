import type {
  CotizacionRequest,
  CotizacionResultado,
  Paquete,
  TipoValor,
} from "@/domain/types";

// Contrato que TODA aseguradora debe implementar. El multicotizador solo
// conoce esta interfaz: para agregar una nueva aseguradora basta con crear
// un archivo que exporte un objeto que cumpla `InsurerAdapter` y registrarlo
// en `registry.ts`.
export interface InsurerAdapter {
  id: string;
  nombre: string;
  // Descuento comercial (%) por defecto que ofrece la aseguradora. El broker
  // puede sobreescribirlo por cotización desde el formulario.
  descuentoDefault: number;
  // Tiempo máximo de espera (ms) para esta aseguradora. Las integraciones
  // reales que encadenan varias llamadas necesitan más margen que el resto.
  timeoutMs?: number;
  // Paquetes que cotiza; por omisión los estándar (Amplia, Limitada, RC).
  paquetes?: readonly Paquete[];
  // Tipos de valor que acepta; por omisión solo valor comercial.
  tiposValor?: readonly TipoValor[];
  cotizar(request: CotizacionRequest): Promise<CotizacionResultado>;
}
