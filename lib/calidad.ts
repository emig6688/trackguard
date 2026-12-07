import "server-only";
import type { ScopedPrismaClient } from "@/lib/tenant-prisma";
import {
  agruparLecturas,
  conHuecos,
  estadoConexion,
  type EstadoConexion,
  type PuntoConHueco,
} from "@/lib/telemetria-frio";
import {
  ORDEN_NIVEL,
  armarFranjaEquipo,
  armarFranjaTemperatura,
  evaluarEstadoFrio,
  type EstadoFrio,
  type EstadoTramo,
  type EstadoTramoEquipo,
  type Rango,
  type Tramo,
} from "@/lib/estado-frio";
import type { TipoNotificacion } from "@/app/generated/prisma/client";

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

// El control de sensores corre cada 10 min: con 30 sin registro ya falló varias.
const MINUTOS_CONTROL_ATRASADO = 30;

const TIPOS_FALLA_SENSOR: TipoNotificacion[] = ["SENSOR_FRIO_SIN_SENAL", "SENSOR_FRIO_SIN_TEMPERATURA"];

/** Incidente de frío: excursión de temperatura o falla del sensor. */
export type ExcursionFrio = {
  id: string;
  tipo: TipoNotificacion;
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
  fallasSensor: ExcursionFrio[];
};

/** Temperatura mínima/máxima mientras duró una alerta (índice vehiculoId+fechaHora). */
async function conExtremos(
  prisma: ScopedPrismaClient,
  vehiculoId: string,
  alerta: {
    id: string;
    tipo: TipoNotificacion;
    detalle: string | null;
    createdAt: Date;
    resuelta: boolean;
    resueltaEn: Date | null;
  },
  ahora: Date
): Promise<ExcursionFrio> {
  const base = {
    id: alerta.id,
    tipo: alerta.tipo,
    detalle: alerta.detalle,
    abiertaEn: alerta.createdAt,
    resueltaEn: alerta.resuelta ? alerta.resueltaEn : null,
  };
  if (alerta.tipo !== "TEMPERATURA_FUERA_DE_RANGO") {
    return { ...base, temperaturaMinima: null, temperaturaMaxima: null };
  }
  const extremos = await prisma.lecturaFrio.aggregate({
    where: {
      vehiculoId,
      temperatura: { not: null },
      fechaHora: { gte: alerta.createdAt, lte: alerta.resueltaEn ?? ahora },
    },
    _min: { temperatura: true },
    _max: { temperatura: true },
  });
  return {
    ...base,
    temperaturaMinima: extremos._min.temperatura?.toNumber() ?? null,
    temperaturaMaxima: extremos._max.temperatura?.toNumber() ?? null,
  };
}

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

  const [empresa, lecturas, ultimaLectura, ultimaPosicion, alertas, fallas] = await Promise.all([
    // Empresa no está en MODELOS_CON_EMPRESA: el cliente scopeado no la filtra
    // solo, hay que pedirla por id.
    prisma.empresa.findUniqueOrThrow({
      where: { id: empresaId },
      select: { temperaturaMinimaFrio: true, temperaturaMaximaFrio: true, minutosSinSenalFrio: true },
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
    prisma.alertaFrio.findMany({
      where: { vehiculoId, tipo: { in: TIPOS_FALLA_SENSOR } },
      orderBy: { createdAt: "desc" },
      take: MAX_ALERTAS,
    }),
  ]);

  const lecturasNumericas = lecturas.map((l) => ({
    fechaHora: l.fechaHora,
    temperatura: l.temperatura?.toNumber() ?? null,
  }));
  const puntos = conHuecos(agruparLecturas(lecturasNumericas, minutosPorBalde), minutosPorBalde);

  // Máximo 20 alertas, así que es aceptable una consulta por cada una.
  const excursiones = await Promise.all(alertas.map((a) => conExtremos(prisma, vehiculoId, a, ahora)));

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
    conexion: estadoConexion(vehiculo.sensorFrio.ultimaLecturaEn, ahora, empresa.minutosSinSenalFrio),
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
    fallasSensor: await Promise.all(fallas.map((a) => conExtremos(prisma, vehiculoId, a, ahora))),
  };
}

const HORAS_PANEL = 24;
const DIAS_INCIDENTES = 7;
const INCIDENTES_EN_TARJETA = 3;

type LecturaActual = { fechaHora: Date; temperatura: number | null; equipoEncendido: boolean | null };

// La usan el panel de Calidad y el resumen del Dashboard, para que las dos
// pantallas nunca digan cosas distintas del mismo camión.
function estadoDelVehiculo(datos: {
  sensor: { activo: boolean; ultimaLecturaEn: Date | null } | null;
  minutosSinSenal: number;
  ultimaLectura: LecturaActual | null;
  rango: Rango;
  alertas: { tipo: TipoNotificacion; createdAt: Date; resuelta: boolean; resueltaEn: Date | null }[];
  desde24h: Date;
  ahora: Date;
}) {
  const { sensor, ultimaLectura, rango, alertas, desde24h, ahora } = datos;
  const sensorActivo = sensor?.activo ?? false;
  const conexion = estadoConexion(sensor?.ultimaLecturaEn ?? null, ahora, datos.minutosSinSenal);
  const abierta = alertas.find((a) => a.tipo === "TEMPERATURA_FUERA_DE_RANGO" && !a.resuelta);
  const estado = evaluarEstadoFrio({
    sensorActivo,
    conexion,
    ultimaLectura,
    rango,
    alertaAbiertaDesde: abierta?.createdAt ?? null,
    incidentes24h: alertas.filter((a) => !a.resuelta || (a.resueltaEn != null && a.resueltaEn >= desde24h))
      .length,
    ahora,
  });
  return { estado, conexion, sensorActivo };
}

export type TarjetaCalidad = {
  vehiculo: { id: string; patente: string };
  estado: EstadoFrio;
  sensorActivo: boolean;
  conexion: { estado: EstadoConexion; minutosSinLectura: number | null };
  ultimaLectura: { fechaHora: Date; temperatura: number | null; equipoEncendido: boolean | null } | null;
  puntos: PuntoConHueco[];
  franjaTemperatura: Tramo<EstadoTramo>[];
  franjaEquipo: Tramo<EstadoTramoEquipo>[];
  minima24h: number | null;
  maxima24h: number | null;
  incidentes: ExcursionFrio[];
  incidentesSemana: number;
};

export type PanelCalidad = {
  rango: Rango;
  desde: Date;
  hasta: Date;
  tarjetas: TarjetaCalidad[];
  // Última corrida del control de "sin señal"; atrasado = esos avisos no salen.
  control: { ultimaRevision: Date | null; atrasado: boolean };
};

/** Todo lo que muestra /calidad, con las tarjetas ordenadas por urgencia. */
export async function obtenerPanelCalidad(
  prisma: ScopedPrismaClient,
  empresaId: string,
  ahora: Date = new Date()
): Promise<PanelCalidad> {
  const desde = new Date(ahora.getTime() - HORAS_PANEL * 60 * 60 * 1000);
  const desdeIncidentes = new Date(ahora.getTime() - DIAS_INCIDENTES * 24 * 60 * 60 * 1000);
  const { minutosPorBalde } = CONFIG_PERIODO["24h"];

  const [empresa, vehiculos, corrida] = await Promise.all([
    prisma.empresa.findUniqueOrThrow({
      where: { id: empresaId },
      select: { temperaturaMinimaFrio: true, temperaturaMaximaFrio: true, minutosSinSenalFrio: true },
    }),
    prisma.vehiculo.findMany({
      where: { tieneSensorFrio: true, eliminadoEn: null },
      orderBy: { patente: "asc" },
      include: { sensorFrio: true },
    }),
    prisma.cronEjecucion.findUnique({ where: { nombre: "sensores-frio" }, select: { ejecutadoEn: true } }),
  ]);
  const rango: Rango = {
    minimo: empresa.temperaturaMinimaFrio?.toNumber() ?? null,
    maximo: empresa.temperaturaMaximaFrio?.toNumber() ?? null,
  };

  const tarjetas = await Promise.all(
    vehiculos.map(async (v): Promise<TarjetaCalidad> => {
      const [lecturas, ultima, alertas] = await Promise.all([
        prisma.lecturaFrio.findMany({
          where: { vehiculoId: v.id, fechaHora: { gte: desde, lte: ahora } },
          orderBy: { fechaHora: "asc" },
          select: { fechaHora: true, temperatura: true, equipoEncendido: true },
          take: MAX_LECTURAS,
        }),
        prisma.lecturaFrio.findFirst({
          where: { vehiculoId: v.id },
          orderBy: { fechaHora: "desc" },
          select: { fechaHora: true, temperatura: true, equipoEncendido: true },
        }),
        // Abiertas, o resueltas dentro de la última semana (de temperatura y del sensor).
        prisma.alertaFrio.findMany({
          where: {
            vehiculoId: v.id,
            OR: [{ resuelta: false }, { resueltaEn: { gte: desdeIncidentes } }],
          },
          orderBy: { createdAt: "desc" },
          take: MAX_ALERTAS,
        }),
      ]);

      const numericas = lecturas.map((l) => ({
        fechaHora: l.fechaHora,
        temperatura: l.temperatura?.toNumber() ?? null,
        equipoEncendido: l.equipoEncendido,
      }));
      const temperaturas = numericas.flatMap((l) => (l.temperatura == null ? [] : [l.temperatura]));
      const deTemperatura = alertas.filter((a) => a.tipo === "TEMPERATURA_FUERA_DE_RANGO");
      // La franja de temperatura solo marca excursiones, no fallas del sensor.
      const intervalos = deTemperatura.map((a) => ({
        abiertaEn: a.createdAt,
        resueltaEn: a.resuelta ? a.resueltaEn : null,
      }));
      const ultimaLectura = ultima
        ? {
            fechaHora: ultima.fechaHora,
            temperatura: ultima.temperatura?.toNumber() ?? null,
            equipoEncendido: ultima.equipoEncendido,
          }
        : null;
      const { estado, conexion, sensorActivo } = estadoDelVehiculo({
        sensor: v.sensorFrio,
        minutosSinSenal: empresa.minutosSinSenalFrio,
        ultimaLectura,
        rango,
        alertas,
        desde24h: desde,
        ahora,
      });

      return {
        vehiculo: { id: v.id, patente: v.patente },
        estado,
        sensorActivo,
        conexion,
        ultimaLectura,
        puntos: conHuecos(agruparLecturas(numericas, minutosPorBalde), minutosPorBalde),
        franjaTemperatura: armarFranjaTemperatura(numericas, intervalos, rango, desde, ahora),
        franjaEquipo: armarFranjaEquipo(numericas, desde, ahora),
        minima24h: temperaturas.length ? temperaturas.reduce((a, b) => Math.min(a, b)) : null,
        maxima24h: temperaturas.length ? temperaturas.reduce((a, b) => Math.max(a, b)) : null,
        incidentes: await Promise.all(
          alertas.slice(0, INCIDENTES_EN_TARJETA).map((a) => conExtremos(prisma, v.id, a, ahora))
        ),
        incidentesSemana: alertas.length,
      };
    })
  );

  // El orden por patente se mantiene dentro de cada nivel (sort estable).
  tarjetas.sort((a, b) => ORDEN_NIVEL.indexOf(a.estado.nivel) - ORDEN_NIVEL.indexOf(b.estado.nivel));

  return { rango, desde, hasta: ahora, tarjetas, control: controlDeSensores(corrida, ahora) };
}

function controlDeSensores(corrida: { ejecutadoEn: Date } | null, ahora: Date): PanelCalidad["control"] {
  const ultimaRevision = corrida?.ejecutadoEn ?? null;
  const atrasado =
    !ultimaRevision || ahora.getTime() - ultimaRevision.getTime() > MINUTOS_CONTROL_ATRASADO * 60000;
  return { ultimaRevision, atrasado };
}

export type ResumenFrio = {
  camiones: {
    vehiculo: { id: string; patente: string };
    estado: EstadoFrio;
    temperatura: number | null;
    // false = la temperatura es la última conocida, no la actual.
    temperaturaVigente: boolean;
  }[];
  control: PanelCalidad["control"];
};

/**
 * Versión liviana del panel para el Dashboard: mismo estado por camión, sin
 * traer las lecturas del día. Omite los sensores desactivados.
 */
export async function obtenerResumenFrio(
  prisma: ScopedPrismaClient,
  empresaId: string,
  ahora: Date = new Date()
): Promise<ResumenFrio> {
  const desde = new Date(ahora.getTime() - HORAS_PANEL * 60 * 60 * 1000);

  const [empresa, vehiculos, corrida] = await Promise.all([
    prisma.empresa.findUniqueOrThrow({
      where: { id: empresaId },
      select: { temperaturaMinimaFrio: true, temperaturaMaximaFrio: true, minutosSinSenalFrio: true },
    }),
    prisma.vehiculo.findMany({
      where: { tieneSensorFrio: true, eliminadoEn: null, sensorFrio: { activo: true } },
      orderBy: { patente: "asc" },
      include: { sensorFrio: true },
    }),
    prisma.cronEjecucion.findUnique({ where: { nombre: "sensores-frio" }, select: { ejecutadoEn: true } }),
  ]);
  const rango: Rango = {
    minimo: empresa.temperaturaMinimaFrio?.toNumber() ?? null,
    maximo: empresa.temperaturaMaximaFrio?.toNumber() ?? null,
  };

  const camiones = await Promise.all(
    vehiculos.map(async (v) => {
      const [ultima, alertas] = await Promise.all([
        prisma.lecturaFrio.findFirst({
          where: { vehiculoId: v.id },
          orderBy: { fechaHora: "desc" },
          select: { fechaHora: true, temperatura: true, equipoEncendido: true },
        }),
        prisma.alertaFrio.findMany({
          where: { vehiculoId: v.id, OR: [{ resuelta: false }, { resueltaEn: { gte: desde } }] },
        }),
      ]);
      const ultimaLectura = ultima ? { ...ultima, temperatura: ultima.temperatura?.toNumber() ?? null } : null;
      const { estado, conexion } = estadoDelVehiculo({
        sensor: v.sensorFrio,
        minutosSinSenal: empresa.minutosSinSenalFrio,
        ultimaLectura,
        rango,
        alertas,
        desde24h: desde,
        ahora,
      });
      return {
        vehiculo: { id: v.id, patente: v.patente },
        estado,
        temperatura: ultimaLectura?.temperatura ?? null,
        temperaturaVigente: conexion.estado !== "SIN_SENAL",
      };
    })
  );
  camiones.sort((a, b) => ORDEN_NIVEL.indexOf(a.estado.nivel) - ORDEN_NIVEL.indexOf(b.estado.nivel));

  return { camiones, control: controlDeSensores(corrida, ahora) };
}
