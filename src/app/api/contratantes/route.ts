import { NextResponse } from "next/server";
import { requireApiSesion } from "@/lib/api-auth";
import { listarContratantes } from "@/lib/cotizaciones";

const ROLES_COTIZAN = ["ADMIN", "POLIZAS", "COTIZADOR", "AGENTE"] as const;

export async function GET() {
  const { sesion, error } = await requireApiSesion([...ROLES_COTIZAN]);
  if (error) return error;
  return NextResponse.json({
    contratantes: listarContratantes(sesion.rol !== "ADMIN" ? sesion.id : undefined),
  });
}
