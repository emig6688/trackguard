import "server-only";
import type { ScopedPrismaClient } from "@/lib/tenant-prisma";
import { agruparLecturas, type PuntoGrafico } from "@/lib/telemetria-frio";
import { estaFueraDeRango, type Rango } from "@/lib/estado-frio";
import type { TipoNotificacion } from "@/app/generated/prisma/client";

export const DIAS_MAXIMOS_REPORTE = 31;
// Con un reporte por minuto, 31 días son ~45.000 lecturas.
const MAX_LECTURAS = 60_000;
const HORA_MS = 3600 * 1000;
const DIA_MS = 24 * HORA_MS;

/**
 * Rango de fechas (AAAA-MM-DD, hora argentina, ambos días incluidos) pedido
 * para el informe. null si no sirve. El final nunca pasa de "ahora".
 */
export function periodoDelReporte(
  desdeTexto: string | null,
  hastaTexto: string | null,
  ahora: Date = new Date()
): { desde: Date; hasta: Date } | { error: string } {
  const formato = /^\d{4}-\d{2}-\d{2}$/;
  if (!desdeTexto || !hastaTexto || !formato.test(desdeTexto) || !formato.test(hastaTexto)) {
    return { error: "Elegí la fecha desde y hasta." };
  }
  const desde = new Date(`${desdeTexto}T00:00:00-03:00`);
  const finDelDia = new Date(`${hastaTexto}T23:59:59.999-03:00`);
  if (Number.isNaN(desde.getTime()) || Number.isNaN(finDelDia.getTime())) return { error: "Fecha inválida." };
  if (finDelDia < desde) return { error: "La fecha 'hasta' es anterior a la fecha 'desde'." };
  if (desde > ahora) return { error: "El período todavía no empezó." };
  if (finDelDia.getTime() - desde.getTime() > DIAS_MAXIMOS_REPORTE * DIA_MS) {
    return { error: `El informe admite hasta ${DIAS_MAXIMOS_REPORTE} días.` };
  }
  return { desde, hasta: finDelDia > ahora ? ahora : finDelDia };
}

export type IncidenteReporte = {
  tipo: TipoNotificacion;
  desde: Date;
  hasta: Date | null;
  detalle: string | null;
};

export type DatosReporteTemperatura = {
  empresa: string;
  patente: string;
  rango: Rango;
  desde: Date;
  hasta: Date;
  lecturas: number;
  lecturasConTemperatura: number;
  porcentajeEnRango: number | null;
  minima: number | null;
  maxima: number | null;
  promedio: number | null;
  horasTotales: number;
  horasSinDatos: number;
  // Un punto por hora con al menos una temperatura.
  horas: PuntoGrafico[];
  incidentes: IncidenteReporte[];
};

export async function obtenerDatosReporteTemperatura(
  prisma: ScopedPrismaClient,
  empresaId: string,
  vehiculoId: string,
  desde: Date,
  hasta: Date
): Promise<DatosReporteTemperatura | null> {
  const vehiculo = await prisma.vehiculo.findUnique({
    where: { id: vehiculoId, eliminadoEn: null },
    select: { patente: true },
  });
  if (!vehiculo) return null;

  const [empresa, filas, alertas] = await Promise.all([
    prisma.empresa.findUniqueOrThrow({
      where: { id: empresaId },
      select: { nombre: true, temperaturaMinimaFrio: true, temperaturaMaximaFrio: true },
    }),
    prisma.lecturaFrio.findMany({
      where: { vehiculoId, fechaHora: { gte: desde, lte: hasta } },
      orderBy: { fechaHora: "asc" },
      select: { fechaHora: true, temperatura: true },
      take: MAX_LECTURAS,
    }),
    prisma.alertaFrio.findMany({
      where: {
        vehiculoId,
        createdAt: { lte: hasta },
        OR: [{ resuelta: false }, { resueltaEn: { gte: desde } }],
      },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const rango: Rango = {
    minimo: empresa.temperaturaMinimaFrio?.toNumber() ?? null,
    maximo: empresa.temperaturaMaximaFrio?.toNumber() ?? null,
  };
  const numericas = filas.map((l) => ({ fechaHora: l.fechaHora, temperatura: l.temperatura?.toNumber() ?? null }));
  const temperaturas = numericas.flatMap((l) => (l.temperatura == null ? [] : [l.temperatura]));
  const hayRango = rango.minimo != null || rango.maximo != null;
  const redondear = (v: number) => Math.round(v * 10) / 10;

  const horas = agruparLecturas(numericas, 60);
  const horasTotales = Math.max(1, Math.ceil((hasta.getTime() - desde.getTime()) / HORA_MS));

  return {
    empresa: empresa.nombre,
    patente: vehiculo.patente,
    rango,
    desde,
    hasta,
    lecturas: filas.length,
    lecturasConTemperatura: temperaturas.length,
    porcentajeEnRango:
      hayRango && temperaturas.length
        ? // Hacia abajo: una sola lectura fuera de rango nunca puede mostrar 100 %.
          Math.floor((temperaturas.filter((t) => !estaFueraDeRango(t, rango)).length / temperaturas.length) * 1000) / 10
        : null,
    minima: temperaturas.length ? temperaturas.reduce((a, b) => Math.min(a, b)) : null,
    maxima: temperaturas.length ? temperaturas.reduce((a, b) => Math.max(a, b)) : null,
    promedio: temperaturas.length ? redondear(temperaturas.reduce((a, b) => a + b, 0) / temperaturas.length) : null,
    horasTotales,
    horasSinDatos: Math.max(0, horasTotales - horas.length),
    horas,
    incidentes: alertas.map((a) => ({
      tipo: a.tipo,
      desde: a.createdAt,
      hasta: a.resuelta ? a.resueltaEn : null,
      detalle: a.detalle,
    })),
  };
}
