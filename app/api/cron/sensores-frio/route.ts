import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { revisarSensoresSinSenal } from "@/lib/frio";

export const maxDuration = 60;

/**
 * Busca sensores de frío que dejaron de reportar. Tiene que correr cada 10
 * minutos y el plan Hobby de Vercel solo permite crons diarios, así que NO
 * está en vercel.json: lo llama pg_cron desde Supabase (ver
 * docs/control-sensores-frio.md). Acepta SENSORES_CRON_SECRET (la clave que se
 * carga en Supabase) o CRON_SECRET, como el resto de app/api/cron/*.
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  const autorizado = [process.env.SENSORES_CRON_SECRET, process.env.CRON_SECRET].some(
    (clave) => clave && authHeader === `Bearer ${clave}`
  );
  if (!autorizado) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  const { revisados, alertas, errores } = await revisarSensoresSinSenal();

  // /calidad lo usa para avisar si este control dejó de correr.
  const corrida = {
    ejecutadoEn: new Date(),
    creadas: alertas,
    erroresCount: errores.length,
    errorDetalle: errores.length > 0 ? errores.join(", ") : null,
  };
  await prisma.cronEjecucion.upsert({
    where: { nombre: "sensores-frio" },
    create: { nombre: "sensores-frio", ...corrida },
    update: corrida,
  });

  return NextResponse.json({ revisados, alertas, errores: errores.length });
}
