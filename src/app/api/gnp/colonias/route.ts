import { NextResponse } from "next/server";
import { requireApiSesion } from "@/lib/api-auth";
import { catalogo } from "@/lib/gnp/catalogos";

// Colonias del catálogo de GNP para un código postal (emisión).
export async function GET(req: Request) {
  const { error } = await requireApiSesion(["ADMIN", "POLIZAS", "COTIZADOR", "AGENTE"]);
  if (error) return error;
  const cp = new URL(req.url).searchParams.get("cp")?.trim() ?? "";
  if (!/^\d{5}$/.test(cp)) {
    return NextResponse.json({ error: "Indica un código postal de 5 dígitos." }, { status: 422 });
  }
  try {
    const colonias = (await catalogo("COLONIA", [["CODIGO_POSTAL", cp]]))
      .flat()
      .filter((e) => e.clave && e.nombre)
      .map((e) => ({ id: e.clave, nombre: e.nombre }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    return NextResponse.json({ colonias });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "No se pudo consultar el catálogo de GNP." },
      { status: 502 },
    );
  }
}
