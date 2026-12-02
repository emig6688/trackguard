import "server-only";
import type { PrismaClient } from "@/app/generated/prisma/client";

// Modo captura del piloto (ver TelemetriaCruda en el schema): guarda el cuerpo
// tal cual llegó de Flespi para ver los nombres reales de los parámetros antes
// de fijar el mapeo. Se enciende con TELEMETRIA_FRIO_CAPTURA=1 y se apaga
// quitando la variable — no hace falta tocar código.
const DIAS_DE_RETENCION = 7;
const MAX_CARACTERES_PAYLOAD = 20_000;
// Borrar en cada captura sería trabajo de más con un camión reportando cada
// 30 s; con esta probabilidad la limpieza corre unas pocas veces por hora.
const PROBABILIDAD_DE_LIMPIEZA = 0.02;

export function capturaActiva(): boolean {
  return process.env.TELEMETRIA_FRIO_CAPTURA === "1";
}

/**
 * Nunca lanza: si la captura falla, la ingesta real no tiene que enterarse.
 * Se recibe el cliente de Prisma por parámetro porque TelemetriaCruda es de
 * plataforma (no tiene empresaId: se guarda antes de saber de qué empresa es
 * el dispositivo) y solo la ruta de ingesta puede usar el cliente sin scope.
 */
export async function registrarCaptura(
  db: PrismaClient,
  payload: unknown,
  dispositivoId: string | null,
  resultado: string
): Promise<void> {
  if (!capturaActiva()) return;
  try {
    let guardar: unknown = payload;
    const texto = JSON.stringify(payload ?? null);
    if (texto.length > MAX_CARACTERES_PAYLOAD) {
      guardar = { _truncado: true, inicio: texto.slice(0, MAX_CARACTERES_PAYLOAD) };
    }
    await db.telemetriaCruda.create({
      data: {
        dispositivoId,
        payload: (guardar ?? null) as never,
        resultado: resultado.slice(0, 300),
      },
    });
    if (Math.random() < PROBABILIDAD_DE_LIMPIEZA) {
      const limite = new Date(Date.now() - DIAS_DE_RETENCION * 24 * 60 * 60 * 1000);
      await db.telemetriaCruda.deleteMany({ where: { recibidoEn: { lt: limite } } });
    }
  } catch (error) {
    console.error("[telemetria-frio] no se pudo guardar la captura", error);
  }
}
