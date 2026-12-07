import type { TipoNotificacion } from "@/app/generated/prisma/client";

export const ETIQUETA_INCIDENTE: Partial<Record<TipoNotificacion, string>> = {
  TEMPERATURA_FUERA_DE_RANGO: "Temperatura fuera de rango",
  SENSOR_FRIO_SIN_SENAL: "Sensor sin señal",
  SENSOR_FRIO_SIN_TEMPERATURA: "Sensor sin temperatura",
};
