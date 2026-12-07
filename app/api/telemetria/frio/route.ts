import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { scopedPrisma } from "@/lib/tenant-prisma";
import {
  evaluarAlertaTemperatura,
  evaluarSensorSinTemperatura,
  resolverSensorSinSenal,
  acumularKmPorOdometro,
} from "@/lib/frio";
import {
  aNumero,
  fechaDeReporte,
  normalizarTemperatura,
  parsearEntradas,
  parsearFechaHora,
  resolverEquipoEncendido,
  temperaturaVigente,
  traducirMensajeFlespi,
} from "@/lib/telemetria-frio";
import { registrarCaptura } from "@/lib/telemetria-captura";

// Un lote atrasado (equipo que estuvo sin señal) se procesa de a un mensaje.
export const maxDuration = 60;

const numeroOTexto = z.union([z.number(), z.string()]).nullable().optional();

/**
 * Nuestro contrato de una lectura. Los nombres que manda Flespi (ident, temp,
 * frio, odo, timestamp, position.*) se traducen antes con
 * traducirMensajeFlespi, así que el HTTP stream se configura sin mapear nada.
 * Para ver cómo llegan de verdad los datos, activar TELEMETRIA_FRIO_CAPTURA=1.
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
 *
 * Acepta un mensaje suelto o un arreglo (así envía el HTTP stream de Flespi).
 * Con un arreglo responde 200 aunque algún mensaje se descarte: Flespi no
 * avanza la cola sin un 200, y un solo equipo mal cargado frenaría a todos.
 * Un error inesperado (base caída) sí devuelve 500 para que reintente.
 */
export async function POST(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.TELEMETRIA_FRIO_SECRET || authHeader !== `Bearer ${process.env.TELEMETRIA_FRIO_SECRET}`) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  // Desde acá la captura (si está activa) registra todo lo que llegue,
  // incluso cuerpos inválidos: son justo los que sirven para ajustar el mapeo.
  const texto = await request.text();
  let json: unknown;
  try {
    json = JSON.parse(texto);
  } catch {
    await registrarCaptura(prisma, { _cuerpoNoJson: texto.slice(0, 2000) }, null, "400 cuerpo no es JSON");
    return NextResponse.json({ error: "Body inválido" }, { status: 400 });
  }

  if (!Array.isArray(json)) {
    const { status, body } = await procesarYCapturar(json);
    return NextResponse.json(body, { status });
  }

  // Del más viejo al más nuevo: una lectura anterior a la última procesada no
  // actualiza km ni alertas.
  const mensajes = [...json].sort((a, b) => horaDeMensaje(a) - horaDeMensaje(b));
  let descartados = 0;
  for (const mensaje of mensajes) {
    const { status } = await procesarYCapturar(mensaje);
    if (status !== 200) descartados++;
  }
  return NextResponse.json({ ok: true, recibidos: mensajes.length, descartados });
}

function horaDeMensaje(mensaje: unknown): number {
  const traducido = traducirMensajeFlespi(mensaje) as { fechaHora?: string | number } | null;
  return parsearFechaHora(traducido?.fechaHora)?.getTime() ?? Number.MAX_SAFE_INTEGER;
}

type Resultado = { status: number; body: Record<string, unknown>; resultado: string };

async function procesarYCapturar(crudo: unknown): Promise<Resultado> {
  const mensaje = traducirMensajeFlespi(crudo);
  const id = (mensaje as { dispositivoId?: unknown } | null)?.dispositivoId;
  const respuesta = await procesarMensaje(mensaje);
  await registrarCaptura(
    prisma,
    crudo,
    typeof id === "string" || typeof id === "number" ? String(id) : null,
    `${respuesta.status} ${respuesta.resultado}`
  );
  return respuesta;
}

async function procesarMensaje(json: unknown): Promise<Resultado> {
  const responder = (status: number, body: Record<string, unknown>, resultado: string) => ({
    status,
    body,
    resultado,
  });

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

  const equipo = { id: sensor.id, vehiculoId: sensor.vehiculoId };
  await resolverSensorSinSenal(empresaPrisma, sensor.empresaId, equipo, fechaHora, ahora);
  await evaluarSensorSinTemperatura(empresaPrisma, sensor.empresaId, equipo, { temperatura, fechaHora });
  await evaluarAlertaTemperatura(empresaPrisma, sensor.empresaId, equipo, { temperatura, fechaHora });

  return responder(
    200,
    { ok: true, temperaturaValida: temperatura != null },
    temperatura != null ? "ok" : "ok, sin temperatura válida"
  );
}
