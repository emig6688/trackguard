import "server-only";
import { prisma as prismaGlobal } from "@/lib/prisma";
import { scopedPrisma, type ScopedPrismaClient } from "@/lib/tenant-prisma";
import { obtenerReglaNotificacion, enviarPorCanalesConfigurados } from "@/lib/notificaciones";
import { usuariosDeEmpresaPorRol } from "@/lib/permisos";
import { formatearFechaHora } from "@/lib/fecha";
import { textoDuracion } from "@/lib/telemetria-frio";
import type { TipoNotificacion } from "@/app/generated/prisma/client";

type TipoAlertaFrio = Extract<
  TipoNotificacion,
  "TEMPERATURA_FUERA_DE_RANGO" | "SENSOR_FRIO_SIN_SENAL" | "SENSOR_FRIO_SIN_TEMPERATURA"
>;

/** Manda el aviso según la regla de la empresa (o la de por defecto). */
async function notificarFrio(
  prisma: ScopedPrismaClient,
  empresaId: string,
  tipo: TipoAlertaFrio,
  vehiculoId: string,
  armar: (patente: string) => { asunto: string; mensaje: string }
) {
  const regla = await obtenerReglaNotificacion(prisma, empresaId, tipo);
  if (!regla.activo || regla.roles.length === 0 || regla.canales.length === 0) return;

  const vehiculo = await prisma.vehiculo.findUniqueOrThrow({
    where: { id: vehiculoId },
    select: { patente: true },
  });
  const destinatarios = await usuariosDeEmpresaPorRol(prisma, empresaId, regla.roles);
  const { asunto, mensaje } = armar(vehiculo.patente);
  await enviarPorCanalesConfigurados(prisma, empresaId, destinatarios, regla.canales, tipo, asunto, mensaje, "/calidad");
}

/** Cierra las alertas abiertas de un tipo y, si la empresa quiere, avisa que se solucionó. */
async function resolverAlertas(
  prisma: ScopedPrismaClient,
  empresaId: string,
  tipo: TipoAlertaFrio,
  vehiculoId: string,
  fechaHora: Date,
  armar: (patente: string, duracion: string) => { asunto: string; mensaje: string }
) {
  const abierta = await prisma.alertaFrio.findFirst({
    where: { vehiculoId, tipo, resuelta: false },
    orderBy: { createdAt: "asc" },
  });
  if (!abierta) return;
  const cerradas = await prisma.alertaFrio.updateMany({
    where: { vehiculoId, tipo, resuelta: false },
    data: { resuelta: true, resueltaEn: fechaHora },
  });
  if (cerradas.count === 0) return;

  const empresa = await prisma.empresa.findUniqueOrThrow({
    where: { id: empresaId },
    select: { avisarRecuperacionFrio: true },
  });
  if (!empresa.avisarRecuperacionFrio) return;
  const duracion = textoDuracion(abierta.createdAt, fechaHora);
  await notificarFrio(prisma, empresaId, tipo, vehiculoId, (patente) => armar(patente, duracion));
}

/**
 * Evalúa una lectura de temperatura contra el rango configurado en la
 * empresa (Empresa.temperaturaMinimaFrio/temperaturaMaximaFrio, ver
 * /notificaciones → Calidad y frío) y abre o cierra una AlertaFrio según
 * corresponda:
 *
 * - Si la temperatura queda fuera de rango, se anota desde cuándo
 *   (SensorFrio.fueraDeRangoDesde). Recién cuando lleva
 *   Empresa.minutosToleranciaFrio minutos seguidos fuera de rango se abre la
 *   alerta y se notifica — una apertura de puerta en una entrega no debe
 *   disparar una alarma. Con tolerancia 0 alerta en la primera lectura.
 * - Una sola alerta (y un solo aviso) por excursión, no una por lectura.
 * - Si la temperatura vuelve a estar dentro de rango, se limpia el "desde" y,
 *   si había una alerta sin resolver, se marca resuelta y se avisa que se
 *   normalizó (salvo que la empresa lo haya desactivado).
 * - Sin ninguno de los dos límites configurados, o sin temperatura en la
 *   lectura, no hace nada — Fase 0 del piloto puede no tener el umbral
 *   definido todavía.
 *
 * Se asume que las lecturas llegan en orden: la ingesta (route.ts) no llama a
 * esta función con una lectura más vieja que la última ya procesada.
 */
export async function evaluarAlertaTemperatura(
  prisma: ScopedPrismaClient,
  empresaId: string,
  sensor: { id: string; vehiculoId: string },
  lectura: { temperatura: number | null; fechaHora: Date }
): Promise<void> {
  if (lectura.temperatura == null) return;

  const empresa = await prisma.empresa.findUniqueOrThrow({
    where: { id: empresaId },
    select: { temperaturaMinimaFrio: true, temperaturaMaximaFrio: true, minutosToleranciaFrio: true },
  });
  const minimo = empresa.temperaturaMinimaFrio?.toNumber() ?? null;
  const maximo = empresa.temperaturaMaximaFrio?.toNumber() ?? null;
  if (minimo == null && maximo == null) return;

  const fueraDeRango =
    (minimo != null && lectura.temperatura < minimo) || (maximo != null && lectura.temperatura > maximo);

  const [alertaAbierta, estadoSensor] = await Promise.all([
    prisma.alertaFrio.findFirst({
      where: { vehiculoId: sensor.vehiculoId, tipo: "TEMPERATURA_FUERA_DE_RANGO", resuelta: false },
    }),
    prisma.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id }, select: { fueraDeRangoDesde: true } }),
  ]);

  if (!fueraDeRango) {
    if (estadoSensor.fueraDeRangoDesde) {
      await prisma.sensorFrio.update({ where: { id: sensor.id }, data: { fueraDeRangoDesde: null } });
    }
    if (alertaAbierta) {
      await resolverAlertas(
        prisma,
        empresaId,
        "TEMPERATURA_FUERA_DE_RANGO",
        sensor.vehiculoId,
        lectura.fechaHora,
        (patente, duracion) => ({
          asunto: `Temperatura normalizada: ${patente}`,
          mensaje: `${patente} volvió al rango: ${lectura.temperatura}°C. Estuvo fuera ${duracion}.`,
        })
      );
    }
    return;
  }

  let desde = estadoSensor.fueraDeRangoDesde;
  if (!desde) {
    desde = lectura.fechaHora;
    await prisma.sensorFrio.update({ where: { id: sensor.id }, data: { fueraDeRangoDesde: desde } });
  }

  if (alertaAbierta) return; // ya notificado, sigue fuera de rango

  const minutosFuera = Math.max(0, Math.floor((lectura.fechaHora.getTime() - desde.getTime()) / 60000));
  if (minutosFuera < empresa.minutosToleranciaFrio) return; // todavía dentro de la tolerancia

  const sostenida = empresa.minutosToleranciaFrio > 0 ? `, fuera de rango hace ${minutosFuera} min` : "";
  const detalle = `${lectura.temperatura}°C (rango configurado: ${minimo ?? "sin mínimo"} a ${maximo ?? "sin máximo"}${sostenida})`;
  await prisma.alertaFrio.create({
    data: {
      empresaId,
      sensorFrioId: sensor.id,
      vehiculoId: sensor.vehiculoId,
      tipo: "TEMPERATURA_FUERA_DE_RANGO",
      detalle,
      // La alerta arranca cuando empezó la excursión (hora de la lectura), no
      // cuando llegó el reporte: si el equipo estuvo sin señal y manda un lote
      // atrasado, las horas igual quedan coherentes con la resolución.
      createdAt: desde,
    },
  });

  await notificarFrio(prisma, empresaId, "TEMPERATURA_FUERA_DE_RANGO", sensor.vehiculoId, (patente) => ({
    asunto: `Temperatura fuera de rango: ${patente}`,
    mensaje: `${patente} reportó ${detalle}.`,
  }));
}

/**
 * El equipo reporta pero sin temperatura válida (sensor perdido o sin
 * batería). Mismo esquema que la excursión de temperatura: se anota desde
 * cuándo, recién tras Empresa.minutosSinTemperaturaFrio se abre una única
 * alerta, y la primera temperatura válida la cierra.
 */
export async function evaluarSensorSinTemperatura(
  prisma: ScopedPrismaClient,
  empresaId: string,
  sensor: { id: string; vehiculoId: string },
  lectura: { temperatura: number | null; fechaHora: Date }
): Promise<void> {
  const { sinTemperaturaDesde } = await prisma.sensorFrio.findUniqueOrThrow({
    where: { id: sensor.id },
    select: { sinTemperaturaDesde: true },
  });

  if (lectura.temperatura != null) {
    if (!sinTemperaturaDesde) return;
    await prisma.sensorFrio.update({ where: { id: sensor.id }, data: { sinTemperaturaDesde: null } });
    await resolverAlertas(
      prisma,
      empresaId,
      "SENSOR_FRIO_SIN_TEMPERATURA",
      sensor.vehiculoId,
      lectura.fechaHora,
      (patente, duracion) => ({
        asunto: `Sensor de temperatura recuperado: ${patente}`,
        mensaje: `${patente} volvió a informar temperatura (${lectura.temperatura}°C). Estuvo sin dato ${duracion}.`,
      })
    );
    return;
  }

  const desde = sinTemperaturaDesde ?? lectura.fechaHora;
  if (!sinTemperaturaDesde) {
    await prisma.sensorFrio.update({ where: { id: sensor.id }, data: { sinTemperaturaDesde: desde } });
  }

  const empresa = await prisma.empresa.findUniqueOrThrow({
    where: { id: empresaId },
    select: { minutosSinTemperaturaFrio: true },
  });
  const minutos = Math.floor((lectura.fechaHora.getTime() - desde.getTime()) / 60000);
  if (minutos < empresa.minutosSinTemperaturaFrio) return;

  const abierta = await prisma.alertaFrio.findFirst({
    where: { vehiculoId: sensor.vehiculoId, tipo: "SENSOR_FRIO_SIN_TEMPERATURA", resuelta: false },
    select: { id: true },
  });
  if (abierta) return;

  const detalle = `reporta sin temperatura desde el ${formatearFechaHora(desde)}`;
  await prisma.alertaFrio.create({
    data: {
      empresaId,
      sensorFrioId: sensor.id,
      vehiculoId: sensor.vehiculoId,
      tipo: "SENSOR_FRIO_SIN_TEMPERATURA",
      detalle,
      createdAt: desde,
    },
  });
  await notificarFrio(prisma, empresaId, "SENSOR_FRIO_SIN_TEMPERATURA", sensor.vehiculoId, (patente) => ({
    asunto: `Falla del sensor de temperatura: ${patente}`,
    mensaje: `${patente} ${detalle}. Revisar el sensor del furgón.`,
  }));
}

/**
 * Llega un reporte de un equipo que estaba dado por mudo. Un reporte atrasado
 * (guardado por el equipo mientras no tenía señal) no lo da por recuperado.
 */
export async function resolverSensorSinSenal(
  prisma: ScopedPrismaClient,
  empresaId: string,
  sensor: { id: string; vehiculoId: string },
  fechaHora: Date,
  ahora: Date = new Date()
): Promise<void> {
  const [fila, empresa] = await Promise.all([
    prisma.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id }, select: { sinSenalDesde: true } }),
    prisma.empresa.findUniqueOrThrow({ where: { id: empresaId }, select: { minutosSinSenalFrio: true } }),
  ]);
  if (!fila.sinSenalDesde) return;
  if (ahora.getTime() - fechaHora.getTime() >= empresa.minutosSinSenalFrio * 60000) return;

  const liberado = await prisma.sensorFrio.updateMany({
    where: { id: sensor.id, sinSenalDesde: { not: null } },
    data: { sinSenalDesde: null },
  });
  if (liberado.count === 0) return;
  await resolverAlertas(
    prisma,
    empresaId,
    "SENSOR_FRIO_SIN_SENAL",
    sensor.vehiculoId,
    fechaHora,
    (patente, duracion) => ({
      asunto: `Sensor de frío reconectado: ${patente}`,
      mensaje: `${patente} volvió a reportar después de ${duracion} sin señal.`,
    })
  );
}

/**
 * Control periódico (app/api/cron/sensores-frio): un equipo mudo no manda nada
 * que dispare la alerta, así que hay que ir a buscarlo. Solo mira equipos que
 * ya reportaron alguna vez — uno recién dado de alta y todavía sin instalar no
 * es una falla. `empresaId` acota el control (lo usan los tests).
 */
export async function revisarSensoresSinSenal({
  ahora = new Date(),
  empresaId,
}: { ahora?: Date; empresaId?: string } = {}) {
  const sensores = await prismaGlobal.sensorFrio.findMany({
    where: {
      empresaId,
      activo: true,
      sinSenalDesde: null,
      ultimaLecturaEn: { not: null },
      empresa: { activo: true },
      vehiculo: { activo: true, eliminadoEn: null },
    },
    select: {
      id: true,
      empresaId: true,
      vehiculoId: true,
      ultimaLecturaEn: true,
      fueraDeRangoDesde: true,
      empresa: { select: { minutosSinSenalFrio: true } },
    },
  });

  let alertas = 0;
  const errores: string[] = [];
  for (const sensor of sensores) {
    const ultima = sensor.ultimaLecturaEn!;
    if (ahora.getTime() - ultima.getTime() < sensor.empresa.minutosSinSenalFrio * 60000) continue;
    try {
      const prisma = scopedPrisma(sensor.empresaId);
      const lectura = await prisma.lecturaFrio.findFirst({
        where: { vehiculoId: sensor.vehiculoId, temperatura: { not: null } },
        orderBy: { fechaHora: "desc" },
        select: { temperatura: true },
      });
      let detalle = `sin reportar desde el ${formatearFechaHora(ultima)}`;
      if (lectura?.temperatura != null) {
        detalle += `. Última temperatura: ${lectura.temperatura.toNumber()}°C`;
        // Cubre la excursión que quedó muda antes de cumplir la tolerancia.
        if (sensor.fueraDeRangoDesde) detalle += " (ya estaba fuera de rango)";
      }

      // Reclamo atómico junto con la alerta: dos controles superpuestos, o un
      // reporte que entra justo ahora, no generan un aviso duplicado ni falso.
      const abierta = await prismaGlobal.$transaction(async (tx) => {
        const reclamo = await tx.sensorFrio.updateMany({
          where: { id: sensor.id, sinSenalDesde: null, ultimaLecturaEn: ultima },
          data: { sinSenalDesde: ultima },
        });
        if (reclamo.count === 0) return false;
        await tx.alertaFrio.create({
          data: {
            empresaId: sensor.empresaId,
            sensorFrioId: sensor.id,
            vehiculoId: sensor.vehiculoId,
            tipo: "SENSOR_FRIO_SIN_SENAL",
            detalle,
            createdAt: ultima,
          },
        });
        return true;
      });
      if (!abierta) continue;
      alertas++;

      await notificarFrio(prisma, sensor.empresaId, "SENSOR_FRIO_SIN_SENAL", sensor.vehiculoId, (patente) => ({
        asunto: `Sensor de frío sin señal: ${patente}`,
        mensaje: `${patente} está ${detalle}. Revisar equipo, antena y alimentación.`,
      }));
    } catch (error) {
      console.error(`[sensores-frio] sensor=${sensor.id}`, error);
      errores.push(sensor.id);
    }
  }

  return { revisados: sensores.length, alertas, errores };
}

// Una diferencia mayor entre dos lecturas consecutivas no es manejo normal: es
// un reinicio del odómetro del equipo, un recambio de equipo o un dato
// corrupto. Se re-sincroniza la base sin acreditar esos km.
export const SALTO_MAXIMO_ODOMETRO_M = 300_000;

export type ResultadoOdometro = "BASE" | "SUMADO" | "SIN_CAMBIO" | "REBASE";

/**
 * Suma a Vehiculo.kmActual los km recorridos según el odómetro del equipo
 * (metros). El odómetro del Zero arranca en 0 al instalarlo y no coincide con
 * el del tablero, así que NO se compara contra kmActual: se acredita la
 * diferencia entre lecturas consecutivas (SensorFrio.ultimoOdometroM). Eso
 * respeta las correcciones manuales de km (checklist/combustible): el sensor
 * sigue sumando desde donde esté kmActual.
 *
 * - Primera lectura: solo fija la base, no suma nada.
 * - Diferencia negativa o mayor a SALTO_MAXIMO_ODOMETRO_M: re-sincroniza la
 *   base sin sumar (reinicio/recambio del equipo o dato corrupto).
 * - kmActual es entero: se acreditan los km completos y el resto de metros
 *   queda pendiente para la próxima lectura, no se pierde.
 * - Dos lecturas simultáneas no pueden acreditar lo mismo dos veces: la base
 *   se "reclama" con un update condicional antes de sumar al vehículo.
 */
export async function acumularKmPorOdometro(
  prisma: ScopedPrismaClient,
  sensor: { id: string; vehiculoId: string },
  odometroM: number
): Promise<{ resultado: ResultadoOdometro; kmAcreditados: number }> {
  if (!Number.isFinite(odometroM) || odometroM < 0) return { resultado: "SIN_CAMBIO", kmAcreditados: 0 };

  const actual = await prisma.sensorFrio.findUniqueOrThrow({
    where: { id: sensor.id },
    select: { ultimoOdometroM: true },
  });
  const ultimo = actual.ultimoOdometroM;

  if (ultimo == null) {
    await prisma.sensorFrio.updateMany({
      where: { id: sensor.id, ultimoOdometroM: null },
      data: { ultimoOdometroM: odometroM },
    });
    return { resultado: "BASE", kmAcreditados: 0 };
  }

  const diferencia = odometroM - ultimo;
  if (diferencia < 0 || diferencia > SALTO_MAXIMO_ODOMETRO_M) {
    await prisma.sensorFrio.updateMany({
      where: { id: sensor.id, ultimoOdometroM: ultimo },
      data: { ultimoOdometroM: odometroM },
    });
    return { resultado: "REBASE", kmAcreditados: 0 };
  }

  const km = Math.floor(diferencia / 1000);
  if (km < 1) return { resultado: "SIN_CAMBIO", kmAcreditados: 0 };

  const reclamado = await prisma.sensorFrio.updateMany({
    where: { id: sensor.id, ultimoOdometroM: ultimo },
    data: { ultimoOdometroM: ultimo + km * 1000 },
  });
  if (reclamado.count === 0) return { resultado: "SIN_CAMBIO", kmAcreditados: 0 }; // otra lectura ya lo acreditó

  await prisma.vehiculo.update({
    where: { id: sensor.vehiculoId },
    data: { kmActual: { increment: km } },
  });
  return { resultado: "SUMADO", kmAcreditados: km };
}
