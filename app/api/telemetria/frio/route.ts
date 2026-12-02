import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { scopedPrisma } from "@/lib/tenant-prisma";
import { evaluarAlertaTemperatura, acumularKmPorOdometro } from "@/lib/frio";
import {
  aNumero,
  fechaDeReporte,
  normalizarTemperatura,
  parsearEntradas,
  parsearFechaHora,
  resolverEquipoEncendido,
  temperaturaVigente,
} from "@/lib/telemetria-frio";
import { registrarCaptura } from "@/lib/telemetria-captura";

export const maxDuration = 15;

const numeroOTexto = z.union([z.number(), z.string()]).nullable().optional();

/**
 * Contrato del webhook que hay que configurar en Flespi (reporte custom,
 * ver plan-sensor-frio-rinho.md) — estos son los nombres de campo que
 * ESPERAMOS que Flespi mande, no algo impuesto por Rinho/Flespi: al armar
 * el reporte custom con ayuda de Rinho, se mapean los parámetros reales de
 * la trama a este JSON. Si en la práctica conviene otro nombre de campo, se
 * ajusta este schema, no hace falta ningún otro cambio. Para ver cómo llegan
 * de verdad los datos antes de fijar el mapeo, activar TELEMETRIA_FRIO_CAPTURA=1.
 *
 * Todo valor numérico acepta también texto ("23.5", "INVALID", ""): lo que no
 * sea una lectura válida se trata como "sin lectura", nunca como un error.
 */
const bodySchema = z.object({
  dispositivoId: z.union([z.string().min(1), z.number()]).transform(String),
  // °C directos (o con la escala de TELEMETRIA_FRIO_ESCALA_TEMP).
  temperatura: numeroOTexto,
  // Segundos de antigüedad de la muestra del sensor (parámetro "age"): si es
  // mayor a 5 min la temperatura se descarta por vieja.
  edadSensorSeg: z.number().nullable().optional(),
  // Estado del equipo ya resuelto, si Flespi lo puede calcular...
  equipoEncendido: z.boolean().nullable().optional(),
  // ...o la máscara de entradas digitales (bit 7 = ignición, bits 0-6 =
  // IN0..IN6); el bit del equipo de frío se configura por vehículo.
  entradas: numeroOTexto,
  latitud: z.number().nullable().optional(),
  longitud: z.number().nullable().optional(),
  // Odómetro del EQUIPO en metros (arranca en 0 al instalarlo): se acredita la
  // diferencia entre lecturas, no se compara contra el km del vehículo.
  odometroM: numeroOTexto,
  // Contrato anterior: km absolutos, solo suben kmActual si son mayores. Se
  // ignora cuando llega odometroM.
  kmOdometro: z.number().int().nonnegative().nullable().optional(),
  // ISO 8601, o segundos/milisegundos desde 1970 (como manda Flespi).
  fechaHora: z.union([z.string(), z.number()]).optional(),
});

function divisorDeTemperatura(): number {
  const valor = Number(process.env.TELEMETRIA_FRIO_ESCALA_TEMP);
  return Number.isFinite(valor) && valor > 0 ? valor : 1;
}

/**
 * Ingesta de telemetría de frío (temperatura, encendido/apagado del equipo,
 * posición, km) — mismo patrón fail-closed que app/api/cron/*: un secreto
 * propio (TELEMETRIA_FRIO_SECRET, no reusar CRON_SECRET, este lo manda
 * Flespi en cada webhook) en el header Authorization.
 *
 * dispositivoId no alcanza para saber la empresa de antemano (a diferencia
 * de las Server Actions, este endpoint lo llama Flespi, no un usuario
 * logueado) — por eso arranca con el cliente de Prisma sin escopear solo
 * para resolver el SensorFrio, y recién de ahí en adelante usa el cliente
 * scopeado a esa empresa.
 *
 * Robustez frente a datos reales: Flespi puede reintentar o mandar lotes
 * desordenados, y el sensor manda valores centinela cuando pierde señal. Por
 * eso (1) una lectura repetida se ignora, (2) una más vieja que la última ya
 * procesada solo queda en el historial, sin pisar el estado actual ni los km,
 * y (3) una temperatura imposible se guarda como "sin lectura".
 */
export async function POST(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.TELEMETRIA_FRIO_SECRET || authHeader !== `Bearer ${process.env.TELEMETRIA_FRIO_SECRET}`) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  // Desde acá la captura (si está activa) registra todo lo que llegue,
  // incluso cuerpos inválidos: son justo los que sirven para ajustar el mapeo.
  let cuerpo: unknown = null;
  let dispositivoCapturado: string | null = null;
  const responder = async (status: number, body: Record<string, unknown>, resultado: string) => {
    await registrarCaptura(prisma, cuerpo, dispositivoCapturado, `${status} ${resultado}`);
    return NextResponse.json(body, { status });
  };

  const texto = await request.text();
  let json: unknown;
  try {
    json = JSON.parse(texto);
    cuerpo = json;
  } catch {
    cuerpo = { _cuerpoNoJson: texto.slice(0, 2000) };
    return responder(400, { error: "Body inválido" }, "cuerpo no es JSON");
  }
  if (json && typeof json === "object" && "dispositivoId" in json) {
    const id = (json as { dispositivoId: unknown }).dispositivoId;
    if (typeof id === "string" || typeof id === "number") dispositivoCapturado = String(id);
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return responder(
      400,
      { error: "Body inválido", detalle: parsed.error.flatten() },
      "no cumple el contrato (ver detalle)"
    );
  }
  const datos = parsed.data;

  const sensor = await prisma.sensorFrio.findUnique({
    where: { dispositivoId: datos.dispositivoId },
    select: {
      id: true,
      empresaId: true,
      vehiculoId: true,
      activo: true,
      ultimaLecturaEn: true,
      entradaEquipoFrio: true,
      equipoFrioInvertido: true,
    },
  });
  if (!sensor || !sensor.activo) {
    return responder(404, { error: "Dispositivo desconocido o inactivo" }, "dispositivo desconocido o inactivo");
  }

  const empresaPrisma = scopedPrisma(sensor.empresaId);
  const ahora = new Date();
  const fechaHora = fechaDeReporte(parsearFechaHora(datos.fechaHora), ahora);
  const temperatura = temperaturaVigente(
    normalizarTemperatura(datos.temperatura, divisorDeTemperatura()),
    datos.edadSensorSeg
  );
  const equipoEncendido =
    datos.equipoEncendido ??
    resolverEquipoEncendido(parsearEntradas(datos.entradas), sensor.entradaEquipoFrio, sensor.equipoFrioInvertido);
  const odometroM = aNumero(datos.odometroM);

  // Flespi reintenta si no recibe un 2xx: una lectura repetida se confirma
  // sin guardarla otra vez.
  const repetida = await empresaPrisma.lecturaFrio.findFirst({
    where: { vehiculoId: sensor.vehiculoId, fechaHora },
    select: { id: true },
  });
  if (repetida) return responder(200, { ok: true, repetida: true }, "lectura repetida, ignorada");

  await empresaPrisma.lecturaFrio.create({
    data: {
      empresaId: sensor.empresaId,
      sensorFrioId: sensor.id,
      vehiculoId: sensor.vehiculoId,
      fechaHora,
      temperatura: temperatura ?? undefined,
      equipoEncendido: equipoEncendido ?? undefined,
      latitud: datos.latitud ?? undefined,
      longitud: datos.longitud ?? undefined,
      kmOdometro: datos.kmOdometro ?? undefined,
    },
  });

  // Una lectura más vieja que la última ya procesada (lote desordenado) queda
  // en el historial pero no toca el estado actual: un odómetro más bajo
  // pasaría por reinicio y la lectura siguiente se acreditaría dos veces.
  const enOrden = !sensor.ultimaLecturaEn || fechaHora.getTime() >= sensor.ultimaLecturaEn.getTime();
  if (!enOrden) {
    return responder(200, { ok: true, fueraDeOrden: true }, "lectura anterior a la última, solo historial");
  }

  await empresaPrisma.sensorFrio.update({
    where: { id: sensor.id },
    data: { ultimaLecturaEn: fechaHora },
  });

  if (odometroM != null) {
    await acumularKmPorOdometro(empresaPrisma, { id: sensor.id, vehiculoId: sensor.vehiculoId }, odometroM);
  } else if (datos.kmOdometro != null) {
    await empresaPrisma.vehiculo.updateMany({
      where: { id: sensor.vehiculoId, kmActual: { lt: datos.kmOdometro } },
      data: { kmActual: datos.kmOdometro },
    });
  }

  await evaluarAlertaTemperatura(
    empresaPrisma,
    sensor.empresaId,
    { id: sensor.id, vehiculoId: sensor.vehiculoId },
    { temperatura, fechaHora }
  );

  return responder(
    200,
    { ok: true, temperaturaValida: temperatura != null },
    temperatura != null ? "ok" : "ok, sin temperatura válida"
  );
}
