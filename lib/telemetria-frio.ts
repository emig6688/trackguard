// Funciones puras (sin acceso a base de datos) para interpretar lo que manda
// Flespi antes de guardarlo o evaluar alertas. Separadas de lib/frio.ts para
// poder testearlas sin Postgres y usarlas también desde componentes.

// Una cámara frigorífica real nunca está fuera de este rango. Lo que cae
// afuera es un valor centinela del sensor ("sin lectura", típicamente -99) o
// un error de escala — guardarlo como temperatura real dispararía una alerta
// falsa de "fuera de rango".
export const TEMPERATURA_MINIMA_CREIBLE = -60;
export const TEMPERATURA_MAXIMA_CREIBLE = 80;

// Tolerancia a un reloj del equipo adelantado (por ejemplo sin fix de GPS).
const TOLERANCIA_FUTURO_MS = 5 * 60 * 1000;

// Texto que el sensor/Flespi puede mandar en lugar de un número cuando no hay
// lectura válida (la documentación de Rinho menciona INVALID y campos vacíos).
const TEXTOS_SIN_LECTURA = new Set(["", "invalid", "na", "n/a", "null", "nan", "none", "-"]);

export function aNumero(valor: number | string | null | undefined): number | null {
  if (valor == null) return null;
  if (typeof valor === "number") return Number.isFinite(valor) ? valor : null;
  const texto = valor.trim().toLowerCase();
  if (TEXTOS_SIN_LECTURA.has(texto)) return null;
  const numero = Number(texto.replace(",", "."));
  return Number.isFinite(numero) ? numero : null;
}

/**
 * Convierte lo que llegó como temperatura en °C reales, o null si no es una
 * lectura válida. `divisor` corrige la escala si el equipo manda décimas de
 * grado. Rinho confirmó (7/12/2026) que llega directo en °C con un decimal,
 * así que TELEMETRIA_FRIO_ESCALA_TEMP no hace falta; queda por si cambia.
 */
export function normalizarTemperatura(
  valor: number | string | null | undefined,
  divisor = 1
): number | null {
  const crudo = aNumero(valor);
  if (crudo == null) return null;
  const escala = Number.isFinite(divisor) && divisor > 0 ? divisor : 1;
  const grados = crudo / escala;
  if (grados < TEMPERATURA_MINIMA_CREIBLE || grados > TEMPERATURA_MAXIMA_CREIBLE) return null;
  return Math.round(grados * 100) / 100; // la columna es Decimal(5,2)
}

/** 1/0 (como lo manda la plantilla de Rinho, "frio:1:'IN(0)'"), booleano o texto. */
export function aEncendido(valor: unknown): boolean | null {
  if (valor === true || valor === 1 || valor === "1") return true;
  if (valor === false || valor === 0 || valor === "0") return false;
  return null;
}

// Nombre propio -> nombres con los que puede llegar desde Flespi. temp, frio y
// odo son los de la plantilla Wialon IPS que confirmó Rinho, y Flespi los
// entrega como custom.temp, custom.frio, etc. (visto en el canal real el
// 7/12/2026); ident, timestamp, position.* y din son los estándar de Flespi.
const NOMBRES_FLESPI: Record<string, string[]> = {
  dispositivoId: ["ident"],
  temperatura: ["custom.temp", "custom_temp", "temp"],
  equipoEncendido: ["custom.frio", "custom_frio", "frio"],
  odometroM: ["custom.odo", "custom_odo", "odo"],
  fechaHora: ["timestamp"],
  latitud: ["position.latitude", "position_latitude"],
  longitud: ["position.longitude", "position_longitude"],
  entradas: ["din"],
};

/**
 * Traduce un mensaje tal como lo reenvía el HTTP stream de Flespi a nuestro
 * contrato. Un campo que ya viene con nuestro nombre no se pisa, así el mismo
 * endpoint acepta los dos formatos.
 */
export function traducirMensajeFlespi(mensaje: unknown): unknown {
  if (!mensaje || typeof mensaje !== "object" || Array.isArray(mensaje)) return mensaje;
  const original = mensaje as Record<string, unknown>;
  const salida: Record<string, unknown> = { ...original };
  for (const [propio, ajenos] of Object.entries(NOMBRES_FLESPI)) {
    if (salida[propio] !== undefined) continue;
    const ajeno = ajenos.find((nombre) => original[nombre] !== undefined);
    if (ajeno) salida[propio] = original[ajeno];
  }
  if (salida.equipoEncendido !== undefined) salida.equipoEncendido = aEncendido(salida.equipoEncendido);
  return salida;
}

/**
 * Máscara de entradas digitales del Zero: bit 7 = ignición, bits 0-6 =
 * IN0..IN6. Llega como entero (en Wialon IPS) o como texto decimal/0xHH.
 */
export function parsearEntradas(valor: number | string | null | undefined): number | null {
  if (valor == null) return null;
  if (typeof valor === "number") {
    return Number.isInteger(valor) && valor >= 0 && valor <= 255 ? valor : null;
  }
  const texto = valor.trim().toLowerCase();
  let numero: number;
  if (/^0x[0-9a-f]{1,2}$/.test(texto)) numero = parseInt(texto.slice(2), 16);
  else if (/^\d{1,3}$/.test(texto)) numero = Number(texto);
  else return null;
  return numero >= 0 && numero <= 255 ? numero : null;
}

/**
 * Estado del equipo de frío a partir de la máscara de entradas, según qué
 * entrada está cableada (SensorFrio.entradaEquipoFrio) y si la señal viene
 * invertida. null si no se puede saber (sin máscara o entrada sin configurar).
 */
export function resolverEquipoEncendido(
  entradas: number | null,
  entradaEquipoFrio: number | null,
  invertido: boolean
): boolean | null {
  if (entradas == null || entradaEquipoFrio == null) return null;
  if (!Number.isInteger(entradaEquipoFrio) || entradaEquipoFrio < 0 || entradaEquipoFrio > 6) return null;
  const encendida = ((entradas >> entradaEquipoFrio) & 1) === 1;
  return invertido ? !encendida : encendida;
}

/**
 * Flespi manda el timestamp en segundos (a veces con decimales) y nuestro
 * contrato también acepta ISO 8601. Un número menor a 1e11 se interpreta como
 * segundos, mayor como milisegundos.
 */
export function parsearFechaHora(valor: string | number | undefined | null): Date | null {
  if (valor == null) return null;
  let fecha: Date;
  if (typeof valor === "number") {
    if (!Number.isFinite(valor) || valor <= 0) return null;
    fecha = new Date(valor < 1e11 ? valor * 1000 : valor);
  } else {
    fecha = new Date(valor);
  }
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

/**
 * Hora del reporte, acotada a "ahora": un reloj adelantado del equipo (por
 * ejemplo sin fix de GPS) nunca produce una lectura en el futuro. Sin hora en
 * el cuerpo, se usa la de recepción.
 *
 * Se usa la hora del REPORTE y no la de la muestra del sensor (reporte menos
 * "age"): dos reportes consecutivos pueden repetir la misma muestra y caer en
 * el mismo instante, y el segundo trae posición, odómetro y estado del equipo
 * nuevos que no hay que perder.
 */
export function fechaDeReporte(fechaHora: Date | null, ahora: Date = new Date()): Date {
  const base = fechaHora ?? ahora;
  return base.getTime() > ahora.getTime() + TOLERANCIA_FUTURO_MS ? ahora : base;
}

// Con el sensor ya perdido, el equipo puede seguir repitiendo la última
// muestra en cada reporte. Una temperatura más vieja que esto es un dato
// viejo, no la temperatura actual del furgón, y se descarta.
export const EDAD_MAXIMA_TEMPERATURA_SEG = 300;

export function temperaturaVigente(
  temperatura: number | null,
  edadSensorSeg: number | null | undefined
): number | null {
  if (temperatura == null) return null;
  if (edadSensorSeg != null && Number.isFinite(edadSensorSeg) && edadSensorSeg > EDAD_MAXIMA_TEMPERATURA_SEG) {
    return null;
  }
  return temperatura;
}

export type EstadoConexion = "SIN_DATOS" | "EN_LINEA" | "DEMORADO" | "SIN_SENAL";

// Un camión detenido reporta cada ~5 min (ver plan); con 15 min sin lectura ya
// se perdió más de un reporte, con una hora es una señal clara de problema.
export const MINUTOS_EN_LINEA = 15;
export const MINUTOS_DEMORADO = 60;

export function estadoConexion(
  ultimaLecturaEn: Date | null,
  ahora: Date = new Date(),
  // Empresa.minutosSinSenalFrio: la pantalla dice "sin señal" cuando también
  // sale el aviso.
  minutosSinSenal: number = MINUTOS_DEMORADO
): { estado: EstadoConexion; minutosSinLectura: number | null } {
  if (!ultimaLecturaEn) return { estado: "SIN_DATOS", minutosSinLectura: null };
  const minutos = Math.max(0, Math.floor((ahora.getTime() - ultimaLecturaEn.getTime()) / 60000));
  if (minutos <= Math.min(minutosSinSenal, MINUTOS_EN_LINEA)) return { estado: "EN_LINEA", minutosSinLectura: minutos };
  if (minutos <= minutosSinSenal) return { estado: "DEMORADO", minutosSinLectura: minutos };
  return { estado: "SIN_SENAL", minutosSinLectura: minutos };
}

export function textoMinutos(minutos: number): string {
  if (minutos < 1) return "menos de 1 min";
  if (minutos < 60) return `${minutos} min`;
  const horas = Math.floor(minutos / 60);
  if (horas < 48) return `${horas} h ${minutos % 60} min`;
  return `${Math.floor(horas / 24)} días`;
}

export type PuntoGrafico = { inicio: Date; promedio: number; minimo: number; maximo: number };

/**
 * Agrupa lecturas en baldes de `minutosPorBalde` para graficar sin dibujar
 * miles de puntos. Ignora las lecturas sin temperatura.
 */
export function agruparLecturas(
  lecturas: { fechaHora: Date; temperatura: number | null }[],
  minutosPorBalde: number
): PuntoGrafico[] {
  const tamano = minutosPorBalde * 60000;
  const baldes = new Map<number, { suma: number; n: number; min: number; max: number }>();
  for (const l of lecturas) {
    if (l.temperatura == null) continue;
    const clave = Math.floor(l.fechaHora.getTime() / tamano) * tamano;
    const b = baldes.get(clave);
    if (b) {
      b.suma += l.temperatura;
      b.n += 1;
      b.min = Math.min(b.min, l.temperatura);
      b.max = Math.max(b.max, l.temperatura);
    } else {
      baldes.set(clave, { suma: l.temperatura, n: 1, min: l.temperatura, max: l.temperatura });
    }
  }
  return [...baldes.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([clave, b]) => ({
      inicio: new Date(clave),
      promedio: Math.round((b.suma / b.n) * 100) / 100,
      minimo: b.min,
      maximo: b.max,
    }));
}

export type PuntoConHueco = {
  t: number;
  promedio: number | null;
  minimo: number | null;
  maximo: number | null;
};

/**
 * Prepara la serie para el gráfico: cuando entre dos baldes hay un hueco de
 * más de `maximoBaldesVacios` baldes (sensor sin señal, camión apagado), mete
 * un punto sin valor para que la línea se corte en vez de unir con una recta
 * dos momentos que no tienen nada que ver — una recta ahí parecería una
 * medición continua que nunca existió.
 */
export function conHuecos(
  puntos: PuntoGrafico[],
  minutosPorBalde: number,
  maximoBaldesVacios = 3
): PuntoConHueco[] {
  const tamano = minutosPorBalde * 60000;
  const resultado: PuntoConHueco[] = [];
  puntos.forEach((p, i) => {
    const t = p.inicio.getTime();
    if (i > 0) {
      const anterior = puntos[i - 1].inicio.getTime();
      if (t - anterior > tamano * maximoBaldesVacios) {
        resultado.push({ t: anterior + tamano, promedio: null, minimo: null, maximo: null });
      }
    }
    resultado.push({ t, promedio: p.promedio, minimo: p.minimo, maximo: p.maximo });
  });
  return resultado;
}

export function textoDuracion(desde: Date, hasta: Date): string {
  return textoMinutos(Math.max(0, Math.floor((hasta.getTime() - desde.getTime()) / 60000)));
}
