import {
  type TipoValor,
  PAQUETES_ESTANDAR,
  TIPO_VALOR_LABEL,
  tipoValorDe,
  type CotizacionRequest,
  type CotizacionResultado,
  type Paquete,
} from "@/domain/types";
import { ADAPTERS } from "@/insurers/registry";

const TIMEOUT_MS = 15_000;

// Las primas simuladas no se muestran al agente salvo en desarrollo: una prima
// inventada desvirtúa el comparativo.
const PERMITIR_SIMULADAS = process.env.PERMITIR_PRIMAS_SIMULADAS === "true";

function sinPrimaSimulada(r: CotizacionResultado): CotizacionResultado {
  if (PERMITIR_SIMULADAS || r.origen !== "simulado") return r;
  return {
    aseguradoraId: r.aseguradoraId,
    aseguradora: r.aseguradora,
    status: "error",
    paquete: r.paquete,
    moneda: "MXN",
    coberturas: [],
    error: `${r.aseguradora} no cotizó: no encontramos este vehículo en su catálogo. Elige la versión en el catálogo de ${r.aseguradora} para cotizar.`,
  };
}

function withTimeout(
  adapterId: string,
  aseguradora: string,
  paquete: CotizacionRequest["paquete"],
  promise: Promise<CotizacionResultado>,
  timeoutMs: number,
): Promise<CotizacionResultado> {
  const timeout = new Promise<CotizacionResultado>((resolve) =>
    setTimeout(
      () =>
        resolve({
          aseguradoraId: adapterId,
          aseguradora,
          status: "error",
          paquete,
          moneda: "MXN",
          coberturas: [],
          error: "Tiempo de espera agotado al consultar el web service.",
        }),
      timeoutMs,
    ),
  );
  return Promise.race([promise, timeout]);
}

// Consulta todas las aseguradoras en paralelo. Una falla no tumba al resto.
// Varias aseguradoras etiquetan daños y robo como "Valor comercial" sin
// importar la base cotizada; se muestra la que se pidió.
function conEtiquetaTipoValor(r: CotizacionResultado, tipo: TipoValor): CotizacionResultado {
  if (tipo === "COMERCIAL") return r;
  const etiqueta = TIPO_VALOR_LABEL[tipo];
  return {
    ...r,
    coberturas: r.coberturas.map((c) =>
      c.sumaAsegurada && /^valor comercial/i.test(c.sumaAsegurada)
        ? { ...c, sumaAsegurada: c.sumaAsegurada.replace(/^valor comercial/i, etiqueta) }
        : c,
    ),
  };
}

export async function cotizarTodas(
  request: CotizacionRequest,
): Promise<CotizacionResultado[]> {
  const filtro = request.aseguradoras;
  const adapters = filtro?.length
    ? ADAPTERS.filter((a) => filtro.includes(a.id))
    : ADAPTERS;
  const resultados = await Promise.all(
    adapters.map(async (adapter) => {
      if (!(adapter.paquetes ?? PAQUETES_ESTANDAR).includes(request.paquete)) {
        return {
          aseguradoraId: adapter.id,
          aseguradora: adapter.nombre,
          status: "error" as const,
          paquete: request.paquete,
          moneda: "MXN" as const,
          coberturas: [],
          noOfrecido: true,
          error: `${adapter.nombre} no ofrece un paquete superior a Amplia.`,
        };
      }
      const tipoValor = tipoValorDe(request.vehiculo);
      if (!(adapter.tiposValor ?? ["COMERCIAL"]).includes(tipoValor)) {
        return {
          aseguradoraId: adapter.id,
          aseguradora: adapter.nombre,
          status: "error" as const,
          paquete: request.paquete,
          moneda: "MXN" as const,
          coberturas: [],
          noOfrecido: true,
          error: `${adapter.nombre} no cotiza a ${TIPO_VALOR_LABEL[tipoValor].toLowerCase()}.`,
        };
      }
      try {
        return conEtiquetaTipoValor(
          sinPrimaSimulada(
            await withTimeout(
              adapter.id,
              adapter.nombre,
              request.paquete,
              adapter.cotizar(request),
              adapter.timeoutMs ?? TIMEOUT_MS,
            ),
          ),
          tipoValor,
        );
      } catch (err) {
        return {
          aseguradoraId: adapter.id,
          aseguradora: adapter.nombre,
          status: "error" as const,
          paquete: request.paquete,
          moneda: "MXN" as const,
          coberturas: [],
          error: err instanceof Error ? err.message : "Error desconocido.",
        };
      }
    }),
  );

  // Ordena: primero las exitosas por prima ascendente, luego las que fallaron.
  return resultados.sort((a, b) => {
    if (a.status !== b.status) return a.status === "success" ? -1 : 1;
    const pa = a.prima?.primaTotal ?? Infinity;
    const pb = b.prima?.primaTotal ?? Infinity;
    return pa - pb;
  });
}

// Cotiza cada paquete solicitado (`paquetes`, o solo `paquete`) con todas las
// aseguradoras. Devuelve la lista plana; cada resultado trae su `paquete`.
export async function cotizarPaquetes(
  request: CotizacionRequest,
): Promise<CotizacionResultado[]> {
  const paquetes: Paquete[] = request.paquetes?.length
    ? Array.from(new Set(request.paquetes))
    : [request.paquete];
  const porPaquete = await Promise.all(
    paquetes.map((paquete) => cotizarTodas({ ...request, paquete })),
  );
  return porPaquete.flat();
}
