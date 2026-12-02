import "server-only";
import type { ScopedPrismaClient } from "@/lib/tenant-prisma";
import { obtenerReglaNotificacion, enviarPorCanalesConfigurados } from "@/lib/notificaciones";
import { usuariosDeEmpresaPorRol } from "@/lib/permisos";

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
 *   si había una alerta sin resolver, se marca resuelta (sin volver a
 *   notificar).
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
      await prisma.alertaFrio.update({
        where: { id: alertaAbierta.id },
        data: { resuelta: true, resueltaEn: lectura.fechaHora },
      });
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

  const regla = await obtenerReglaNotificacion(prisma, empresaId, "TEMPERATURA_FUERA_DE_RANGO");
  if (!regla.activo || regla.roles.length === 0 || regla.canales.length === 0) return;

  const vehiculo = await prisma.vehiculo.findUniqueOrThrow({
    where: { id: sensor.vehiculoId },
    select: { patente: true },
  });
  const destinatarios = await usuariosDeEmpresaPorRol(prisma, empresaId, regla.roles);
  await enviarPorCanalesConfigurados(
    prisma,
    empresaId,
    destinatarios,
    regla.canales,
    "TEMPERATURA_FUERA_DE_RANGO",
    `Temperatura fuera de rango: ${vehiculo.patente}`,
    `${vehiculo.patente} reportó ${detalle}.`,
    "/calidad"
  );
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
