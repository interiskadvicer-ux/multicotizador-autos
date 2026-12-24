// Da de alta pólizas de autos de GNP con sus recibos. Uso:
//   npx tsx scripts/alta-polizas-gnp.ts 00000733261259 00000741604128
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

async function main() {
  const numeros = process.argv.slice(2).filter((n) => /^\d+$/.test(n));
  if (!numeros.length) throw new Error("Indica uno o más números de póliza de GNP.");
  const { altaPolizasGnp } = await import("../src/lib/cobranza-diaria/gnp");
  const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
  const r = await altaPolizasGnp(numeros, hoy);
  console.log(`Altas: ${r.altas.join(", ") || "ninguna"}`);
  console.log(`Ya existían: ${r.existentes.join(", ") || "ninguna"}`);
  for (const e of r.errores) console.log(`Error ${e.numeroPoliza}: ${e.mensaje}`);
  process.exitCode = r.errores.length ? 1 : 0;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
