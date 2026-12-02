import "server-only";
import type { ScopedPrismaClient } from "@/lib/tenant-prisma";
import {
  agruparLecturas,
  conHuecos,
  estadoConexion,
  type EstadoConexion,
  type PuntoConHueco,
} from "@/lib/telemetria-frio";

export type PeriodoCalidad = "24h" | "7d";

// Con un reporte por minuto, 24 h son ~1.440 lecturas y 7 días ~10.000: se
// agrupan en baldes para no dibujar miles de puntos.
const CONFIG_PERIODO: Record<PeriodoCalidad, { horas: number; minutosPorBalde: number }> = {
  "24h": { horas: 24, minutosPorBalde: 5 },
  "7d": { horas: 24 * 7, minutosPorBalde: 30 },
};

// Tope defensivo de filas leídas por consulta del detalle.
const MAX_LECTURAS = 25_000;
const MAX_ALERTAS = 20;

export function periodoDeParametro(valor: string | undefined): PeriodoCalidad {
  return valor === "7d" ? "7d" : "24h";
}

export type ExcursionFrio = {
  id: string;
  detalle: string | null;
  abiertaEn: Date;
  resueltaEn: Date | null;
  temperaturaMinima: number | null;
  temperaturaMaxima: number | null;
};

export type DetalleCalidad = {
  vehiculo: { id: string; patente: string };
  sensor: { dispositivoId: string; activo: boolean; ultimaLecturaEn: Date | null };
  rango: { minimo: number | null; maximo: number | null };
  conexion: { estado: EstadoConexion; minutosSinLectura: number | null };
  ultimaLectura: { fechaHora: Date; temperatura: number | null; equipoEncendido: boolean | null } | null;
  ultimaPosicion: { latitud: number; longitud: number; fechaHora: Date } | null;
  periodo: PeriodoCalidad;
  desde: Date;
  hasta: Date;
  puntos: PuntoConHueco[];
  lecturasEnPeriodo: number;
  lecturasSinTemperatura: number;
  excursiones: ExcursionFrio[];
};

/**
 * Todo lo que muestra /calidad/[id] en una sola llamada. `ahora` es parámetro
 * (y no new Date() en la página) porque un Server Component no puede leer la
 * hora en su cuerpo, y para poder probarlo con una hora fija.
 */
export async function obtenerDetalleCalidad(
  prisma: ScopedPrismaClient,
  empresaId: string,
  vehiculoId: string,
  periodo: PeriodoCalidad,
  ahora: Date = new Date()
): Promise<DetalleCalidad | null> {
  const vehiculo = await prisma.vehiculo.findUnique({
    where: { id: vehiculoId, eliminadoEn: null },
    include: { sensorFrio: true },
  });
  if (!vehiculo || !vehiculo.sensorFrio) return null;

  const { horas, minutosPorBalde } = CONFIG_PERIODO[periodo];
  const desde = new Date(ahora.getTime() - horas * 60 * 60 * 1000);

  const [empresa, lecturas, ultimaLectura, ultimaPosicion, alertas] = await Promise.all([
    // Empresa no está en MODELOS_CON_EMPRESA: el cliente scopeado no la filtra
    // solo, hay que pedirla por id.
    prisma.empresa.findUniqueOrThrow({
      where: { id: empresaId },
      select: { temperaturaMinimaFrio: true, temperaturaMaximaFrio: true },
    }),
    prisma.lecturaFrio.findMany({
      where: { vehiculoId, fechaHora: { gte: desde, lte: ahora } },
      orderBy: { fechaHora: "asc" },
      select: { fechaHora: true, temperatura: true },
      take: MAX_LECTURAS,
    }),
    prisma.lecturaFrio.findFirst({
      where: { vehiculoId },
      orderBy: { fechaHora: "desc" },
      select: { fechaHora: true, temperatura: true, equipoEncendido: true },
    }),
    prisma.lecturaFrio.findFirst({
      where: { vehiculoId, latitud: { not: null }, longitud: { not: null } },
      orderBy: { fechaHora: "desc" },
      select: { fechaHora: true, latitud: true, longitud: true },
    }),
    prisma.alertaFrio.findMany({
      where: { vehiculoId, tipo: "TEMPERATURA_FUERA_DE_RANGO" },
      orderBy: { createdAt: "desc" },
      take: MAX_ALERTAS,
    }),
  ]);

  const lecturasNumericas = lecturas.map((l) => ({
    fechaHora: l.fechaHora,
    temperatura: l.temperatura?.toNumber() ?? null,
  }));
  const puntos = conHuecos(agruparLecturas(lecturasNumericas, minutosPorBalde), minutosPorBalde);

  // Temperatura mínima/máxima mientras duró cada alerta — una consulta por
  // alerta (máximo 20), apoyada en el índice vehiculoId+fechaHora.
  const excursiones: ExcursionFrio[] = await Promise.all(
    alertas.map(async (a) => {
      const extremos = await prisma.lecturaFrio.aggregate({
        where: {
          vehiculoId,
          temperatura: { not: null },
          fechaHora: { gte: a.createdAt, lte: a.resueltaEn ?? ahora },
        },
        _min: { temperatura: true },
        _max: { temperatura: true },
      });
      return {
        id: a.id,
        detalle: a.detalle,
        abiertaEn: a.createdAt,
        resueltaEn: a.resuelta ? a.resueltaEn : null,
        temperaturaMinima: extremos._min.temperatura?.toNumber() ?? null,
        temperaturaMaxima: extremos._max.temperatura?.toNumber() ?? null,
      };
    })
  );

  return {
    vehiculo: { id: vehiculo.id, patente: vehiculo.patente },
    sensor: {
      dispositivoId: vehiculo.sensorFrio.dispositivoId,
      activo: vehiculo.sensorFrio.activo,
      ultimaLecturaEn: vehiculo.sensorFrio.ultimaLecturaEn,
    },
    rango: {
      minimo: empresa.temperaturaMinimaFrio?.toNumber() ?? null,
      maximo: empresa.temperaturaMaximaFrio?.toNumber() ?? null,
    },
    conexion: estadoConexion(vehiculo.sensorFrio.ultimaLecturaEn, ahora),
    ultimaLectura: ultimaLectura
      ? {
          fechaHora: ultimaLectura.fechaHora,
          temperatura: ultimaLectura.temperatura?.toNumber() ?? null,
          equipoEncendido: ultimaLectura.equipoEncendido,
        }
      : null,
    ultimaPosicion:
      ultimaPosicion && ultimaPosicion.latitud != null && ultimaPosicion.longitud != null
        ? {
            latitud: ultimaPosicion.latitud,
            longitud: ultimaPosicion.longitud,
            fechaHora: ultimaPosicion.fechaHora,
          }
        : null,
    periodo,
    desde,
    hasta: ahora,
    puntos,
    lecturasEnPeriodo: lecturas.length,
    lecturasSinTemperatura: lecturasNumericas.filter((l) => l.temperatura == null).length,
    excursiones,
  };
}
