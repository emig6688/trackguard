"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireRole, ROLES_ADMIN_MANTENIMIENTO } from "@/lib/permisos";

export type SensorFrioState = { error?: string } | undefined;

const sensorSchema = z.object({
  dispositivoId: z.string().trim().min(1, "Falta el ID del dispositivo."),
});

/**
 * Alta/edición del sensor de frío de un vehículo — un solo sensor por
 * vehículo (upsert por vehiculoId). dispositivoId es el identificador que
 * Flespi manda en cada webhook (ver app/api/telemetria/frio/route.ts) para
 * saber a qué vehículo pertenece la lectura; es único en toda la base (no
 * por empresa) porque lo asigna Flespi/Rinho, no nosotros.
 */
export async function guardarSensorFrio(
  vehiculoId: string,
  _prevState: SensorFrioState,
  formData: FormData
): Promise<SensorFrioState> {
  const { user, prisma } = await requireRole(ROLES_ADMIN_MANTENIMIENTO);

  const parsed = sensorSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.flatten().fieldErrors.dispositivoId?.[0] ?? "Datos inválidos." };
  }

  // Entrada digital cableada al equipo de frío (IN0..IN6); vacío = sin cablear.
  const entradaTexto = String(formData.get("entradaEquipoFrio") ?? "").trim();
  let entradaEquipoFrio: number | null = null;
  if (entradaTexto !== "") {
    const numero = Number(entradaTexto);
    if (!Number.isInteger(numero) || numero < 0 || numero > 6) {
      return { error: "La entrada del equipo de frío tiene que ser de IN0 a IN6." };
    }
    entradaEquipoFrio = numero;
  }
  const equipoFrioInvertido = formData.get("equipoFrioInvertido") === "on";

  const previo = await prisma.sensorFrio.findUnique({
    where: { vehiculoId },
    select: { dispositivoId: true },
  });
  // Con un equipo distinto el odómetro vuelve a arrancar de 0: se descarta la
  // base anterior para no acreditar (ni rechazar) una diferencia sin sentido.
  const cambioDeEquipo = previo != null && previo.dispositivoId !== parsed.data.dispositivoId;

  try {
    await prisma.sensorFrio.upsert({
      where: { vehiculoId },
      create: {
        empresaId: user.empresaId!,
        vehiculoId,
        dispositivoId: parsed.data.dispositivoId,
        entradaEquipoFrio,
        equipoFrioInvertido,
      },
      update: {
        dispositivoId: parsed.data.dispositivoId,
        activo: true,
        entradaEquipoFrio,
        equipoFrioInvertido,
        ...(cambioDeEquipo ? { ultimoOdometroM: null } : {}),
      },
    });
  } catch {
    return { error: "Ese ID de dispositivo ya está asignado a otro vehículo." };
  }

  await prisma.vehiculo.update({ where: { id: vehiculoId }, data: { tieneSensorFrio: true } });

  revalidatePath(`/vehiculos/${vehiculoId}`);
  revalidatePath("/calidad");
}

/**
 * Desactiva el sensor sin borrar el historial de lecturas/alertas — el
 * vehículo deja de esperarse en /calidad y el webhook de Flespi para ese
 * dispositivo pasa a rechazarse (ver "!sensor.activo" en la ingesta).
 */
export async function desactivarSensorFrio(vehiculoId: string) {
  const { prisma } = await requireRole(ROLES_ADMIN_MANTENIMIENTO);

  await prisma.sensorFrio.updateMany({
    where: { vehiculoId },
    data: { activo: false, fueraDeRangoDesde: null, sinTemperaturaDesde: null, sinSenalDesde: null },
  });
  // Sin sensor nadie las va a cerrar: no pueden quedar "en curso" para siempre.
  await prisma.alertaFrio.updateMany({
    where: { vehiculoId, resuelta: false },
    data: { resuelta: true, resueltaEn: new Date() },
  });
  await prisma.vehiculo.update({ where: { id: vehiculoId }, data: { tieneSensorFrio: false } });

  revalidatePath(`/vehiculos/${vehiculoId}`);
  revalidatePath("/calidad");
}
