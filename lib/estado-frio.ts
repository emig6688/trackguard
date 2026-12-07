// Reglas puras (sin base de datos) para resumir "cómo está el frío" de un
// camión en el panel de Calidad.
import { textoMinutos, type EstadoConexion } from "@/lib/telemetria-frio";

export type Rango = { minimo: number | null; maximo: number | null };

export function estaFueraDeRango(temperatura: number, rango: Rango): boolean {
  return (
    (rango.minimo != null && temperatura < rango.minimo) ||
    (rango.maximo != null && temperatura > rango.maximo)
  );
}

export type NivelFrio = "PROBLEMA" | "SIN_SENAL" | "ATENCION" | "HUBO" | "SIN_DATOS" | "OK" | "INACTIVO";

// De más a menos urgente: así se ordenan las tarjetas.
export const ORDEN_NIVEL: NivelFrio[] = [
  "PROBLEMA",
  "SIN_SENAL",
  "ATENCION",
  "HUBO",
  "SIN_DATOS",
  "OK",
  "INACTIVO",
];

export type EstadoFrio = { nivel: NivelFrio; titulo: string; detalle: string };

export function evaluarEstadoFrio(datos: {
  sensorActivo: boolean;
  conexion: { estado: EstadoConexion; minutosSinLectura: number | null };
  ultimaLectura: { temperatura: number | null } | null;
  rango: Rango;
  alertaAbiertaDesde: Date | null;
  incidentes24h: number;
  ahora: Date;
}): EstadoFrio {
  const { sensorActivo, conexion, ultimaLectura, rango, alertaAbiertaDesde, incidentes24h, ahora } = datos;
  const sinReportar = textoMinutos(conexion.minutosSinLectura ?? 0);

  if (!sensorActivo) {
    return { nivel: "INACTIVO", titulo: "Sensor desactivado", detalle: "No se está controlando este camión." };
  }
  if (!ultimaLectura) {
    return { nivel: "SIN_DATOS", titulo: "Sin datos todavía", detalle: "El sensor aún no envió ninguna lectura." };
  }
  if (alertaAbiertaDesde) {
    const minutos = Math.max(0, Math.floor((ahora.getTime() - alertaAbiertaDesde.getTime()) / 60000));
    const sinSenal = conexion.estado === "SIN_SENAL" ? ` Además no reporta hace ${sinReportar}.` : "";
    return {
      nivel: "PROBLEMA",
      titulo: "Temperatura fuera de rango",
      detalle: `Hace ${textoMinutos(minutos)}.${sinSenal}`,
    };
  }
  if (conexion.estado === "SIN_SENAL") {
    return { nivel: "SIN_SENAL", titulo: "Sin señal", detalle: `No reporta hace ${sinReportar}.` };
  }
  const { temperatura } = ultimaLectura;
  if (temperatura != null && estaFueraDeRango(temperatura, rango)) {
    return {
      nivel: "ATENCION",
      titulo: "Salió del rango",
      detalle: "Todavía dentro del tiempo de tolerancia; si sigue así se abre la alerta.",
    };
  }
  if (temperatura == null) {
    return {
      nivel: "ATENCION",
      titulo: "Sin lectura de temperatura",
      detalle: "El equipo reporta pero no recibe el sensor del furgón.",
    };
  }
  if (conexion.estado === "DEMORADO") {
    return { nivel: "ATENCION", titulo: "Reporte demorado", detalle: `No reporta hace ${sinReportar}.` };
  }
  if (rango.minimo == null && rango.maximo == null) {
    return { nivel: "ATENCION", titulo: "Sin rango definido", detalle: "Cargá el rango en Parámetros." };
  }
  if (incidentes24h > 0) {
    return {
      nivel: "HUBO",
      titulo: "En rango ahora, pero hubo un inconveniente",
      detalle: `${incidentes24h} ${incidentes24h === 1 ? "incidente" : "incidentes"} en las últimas 24 h.`,
    };
  }
  return { nivel: "OK", titulo: "Todo en orden", detalle: "Temperatura en rango y reportando." };
}

export type EstadoTramo = "ALERTA" | "FUERA_BREVE" | "OK" | "SIN_DATOS";
export type EstadoTramoEquipo = "ENCENDIDO" | "APAGADO" | "SIN_DATOS";
export type Tramo<T> = { inicio: Date; fin: Date; estado: T };

function partir(desde: Date, hasta: Date, cantidad: number) {
  const tamano = (hasta.getTime() - desde.getTime()) / cantidad;
  return Array.from({ length: cantidad }, (_, i) => ({
    inicio: new Date(desde.getTime() + i * tamano),
    fin: new Date(i === cantidad - 1 ? hasta.getTime() : desde.getTime() + (i + 1) * tamano),
  }));
}

function delTramo<L extends { fechaHora: Date }>(lecturas: L[], t: { inicio: Date; fin: Date }, hasta: Date) {
  const esElUltimo = t.fin.getTime() === hasta.getTime();
  return lecturas.filter(
    (l) => l.fechaHora >= t.inicio && (l.fechaHora < t.fin || (esElUltimo && l.fechaHora <= hasta))
  );
}

/**
 * Franja de temperatura: rojo donde hubo una alerta (fuera de rango más que la
 * tolerancia), amarillo donde salió un momento sin llegar a alerta (por ejemplo
 * una puerta abierta en una entrega), verde en rango y gris sin datos.
 */
export function armarFranjaTemperatura(
  lecturas: { fechaHora: Date; temperatura: number | null }[],
  incidentes: { abiertaEn: Date; resueltaEn: Date | null }[],
  rango: Rango,
  desde: Date,
  hasta: Date,
  cantidad = 48
): Tramo<EstadoTramo>[] {
  return partir(desde, hasta, cantidad).map((t) => {
    const conAlerta = incidentes.some((i) => i.abiertaEn < t.fin && (i.resueltaEn ?? hasta) > t.inicio);
    if (conAlerta) return { ...t, estado: "ALERTA" as const };
    const temperaturas = delTramo(lecturas, t, hasta).flatMap((l) => (l.temperatura == null ? [] : [l.temperatura]));
    if (temperaturas.length === 0) return { ...t, estado: "SIN_DATOS" as const };
    const fuera = temperaturas.some((v) => estaFueraDeRango(v, rango));
    return { ...t, estado: fuera ? ("FUERA_BREVE" as const) : ("OK" as const) };
  });
}

/** Franja del equipo de frío: en cada tramo gana lo que más se repitió. */
export function armarFranjaEquipo(
  lecturas: { fechaHora: Date; equipoEncendido: boolean | null }[],
  desde: Date,
  hasta: Date,
  cantidad = 48
): Tramo<EstadoTramoEquipo>[] {
  return partir(desde, hasta, cantidad).map((t) => {
    const estados = delTramo(lecturas, t, hasta).flatMap((l) =>
      l.equipoEncendido == null ? [] : [l.equipoEncendido]
    );
    if (estados.length === 0) return { ...t, estado: "SIN_DATOS" as const };
    const encendidos = estados.filter(Boolean).length;
    return { ...t, estado: encendidos * 2 >= estados.length ? ("ENCENDIDO" as const) : ("APAGADO" as const) };
  });
}
