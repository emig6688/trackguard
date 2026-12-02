import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { evaluarAlertaTemperatura, acumularKmPorOdometro, SALTO_MAXIMO_ODOMETRO_M } from "@/lib/frio";
import { crearEmpresaDePrueba, crearUsuarioDePrueba, borrarEmpresaDePrueba } from "@/lib/test-fixtures";
import type { ScopedPrismaClient } from "@/lib/tenant-prisma";

function sufijoCorto() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

describe("lib/frio.ts", () => {
  let empresaId: string;
  let prisma: ScopedPrismaClient;

  beforeAll(async () => {
    const empresa = await crearEmpresaDePrueba("frio");
    empresaId = empresa.empresaId;
    prisma = empresa.prisma;
  });

  afterAll(async () => {
    await borrarEmpresaDePrueba(empresaId);
  });

  async function crearVehiculoConSensor() {
    const vehiculo = await prisma.vehiculo.create({
      data: {
        empresaId,
        patente: `TSTFRI${sufijoCorto()}`,
        marca: "Test",
        modelo: "Test",
        tieneSensorFrio: true,
      },
    });
    const sensor = await prisma.sensorFrio.create({
      data: { empresaId, vehiculoId: vehiculo.id, dispositivoId: `dev-${sufijoCorto()}` },
    });
    return { vehiculo, sensor };
  }

  describe("evaluarAlertaTemperatura", () => {
    it("sin rango configurado en la empresa, no hace nada", async () => {
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -25, fechaHora: new Date() });

      const alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(0);
    });

    it("sin temperatura en la lectura, no hace nada aunque haya rango configurado", async () => {
      await prisma.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -20, temperaturaMaximaFrio: -10, minutosToleranciaFrio: 0 },
      });
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: null, fechaHora: new Date() });

      const alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(0);
    });

    it("temperatura por debajo del mínimo abre una alerta nueva", async () => {
      await prisma.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -20, temperaturaMaximaFrio: -10, minutosToleranciaFrio: 0 },
      });
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -25, fechaHora: new Date() });

      const alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(1);
      expect(alertas[0].tipo).toBe("TEMPERATURA_FUERA_DE_RANGO");
      expect(alertas[0].resuelta).toBe(false);
    });

    it("temperatura por encima del máximo también abre una alerta", async () => {
      await prisma.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -20, temperaturaMaximaFrio: -10, minutosToleranciaFrio: 0 },
      });
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -2, fechaHora: new Date() });

      const alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(1);
    });

    it("mientras se sigue fuera de rango, no duplica la alerta", async () => {
      await prisma.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -20, temperaturaMaximaFrio: -10, minutosToleranciaFrio: 0 },
      });
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -25, fechaHora: new Date() });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -26, fechaHora: new Date() });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -24, fechaHora: new Date() });

      const alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(1);
    });

    it("al volver a estar en rango, resuelve la alerta abierta sin crear una nueva", async () => {
      await prisma.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -20, temperaturaMaximaFrio: -10, minutosToleranciaFrio: 0 },
      });
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -25, fechaHora: new Date() });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -15, fechaHora: new Date() });

      const alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(1);
      expect(alertas[0].resuelta).toBe(true);
      expect(alertas[0].resueltaEn).not.toBeNull();
    });

    it("una nueva excursión después de resuelta abre una alerta distinta", async () => {
      await prisma.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -20, temperaturaMaximaFrio: -10, minutosToleranciaFrio: 0 },
      });
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -25, fechaHora: new Date() });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -15, fechaHora: new Date() });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -25, fechaHora: new Date() });

      const alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(2);
      expect(alertas.filter((a) => !a.resuelta)).toHaveLength(1);
    });

    it("con regla activa y rol configurado, notifica en la app al abrir la alerta", async () => {
      await prisma.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -20, temperaturaMaximaFrio: -10, minutosToleranciaFrio: 0 },
      });
      const gerente = await crearUsuarioDePrueba(empresaId, "GERENTE");
      await prisma.reglaNotificacion.create({
        data: {
          empresaId,
          tipo: "TEMPERATURA_FUERA_DE_RANGO",
          roles: ["GERENTE"],
          canales: ["EN_APP"],
          activo: true,
        },
      });
      const { sensor } = await crearVehiculoConSensor();

      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -25, fechaHora: new Date() });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -26, fechaHora: new Date() });

      const notificaciones = await prisma.notificacion.findMany({
        where: { usuarioId: gerente.id, tipo: "TEMPERATURA_FUERA_DE_RANGO" },
      });
      expect(notificaciones).toHaveLength(1); // una sola, no una por lectura
    });
  });

  describe("evaluarAlertaTemperatura con tolerancia de minutos", () => {
    const T0 = new Date("2026-12-02T10:00:00Z");
    const enMin = (m: number) => new Date(T0.getTime() + m * 60000);

    async function configurar(tolerancia: number) {
      await prisma.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -1, temperaturaMaximaFrio: 5, minutosToleranciaFrio: tolerancia },
      });
    }

    it("no alerta mientras la excursión no llegue a los minutos de tolerancia", async () => {
      await configurar(5);
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(0) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(2) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(4) });

      expect(await prisma.alertaFrio.count({ where: { vehiculoId: sensor.vehiculoId } })).toBe(0);
    });

    it("abre la alerta al sostenerse fuera de rango los minutos configurados, una sola vez", async () => {
      await configurar(5);
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(0) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9.5, fechaHora: enMin(5) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 10, fechaHora: enMin(8) });

      const alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(1);
      expect(alertas[0].detalle).toContain("fuera de rango hace 5 min");
    });

    it("la alerta arranca cuando empezó la excursión, no cuando llegó el reporte", async () => {
      await configurar(5);
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(0) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(6) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 3, fechaHora: enMin(10) });

      const alerta = await prisma.alertaFrio.findFirstOrThrow({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alerta.createdAt.getTime()).toBe(enMin(0).getTime());
      expect(alerta.resueltaEn?.getTime()).toBe(enMin(10).getTime());
    });

    it("volver a rango antes de cumplir la tolerancia no deja alerta y reinicia la cuenta", async () => {
      await configurar(5);
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(0) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 2, fechaHora: enMin(3) }); // vuelve
      let fila = await prisma.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id } });
      expect(fila.fueraDeRangoDesde).toBeNull();

      // Nueva excursión: tiene que cumplir los 5 minutos desde cero, no desde la anterior.
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(10) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(13) });
      expect(await prisma.alertaFrio.count({ where: { vehiculoId: sensor.vehiculoId } })).toBe(0);

      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(15) });
      expect(await prisma.alertaFrio.count({ where: { vehiculoId: sensor.vehiculoId } })).toBe(1);
      fila = await prisma.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id } });
      expect(fila.fueraDeRangoDesde).not.toBeNull();
    });

    it("una lectura sin temperatura no corta ni reinicia la excursión en curso", async () => {
      await configurar(5);
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(0) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: null, fechaHora: enMin(3) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(6) });

      expect(await prisma.alertaFrio.count({ where: { vehiculoId: sensor.vehiculoId } })).toBe(1);
    });

    it("al resolverse la alerta se limpia el 'desde' y se puede abrir una nueva", async () => {
      await configurar(5);
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(0) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(6) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 3, fechaHora: enMin(10) });

      let alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(1);
      expect(alertas[0].resuelta).toBe(true);

      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(20) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(26) });
      alertas = await prisma.alertaFrio.findMany({ where: { vehiculoId: sensor.vehiculoId } });
      expect(alertas).toHaveLength(2);
    });

    it("con tolerancia 0 alerta en la primera lectura fuera de rango", async () => {
      await configurar(0);
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 9, fechaHora: enMin(0) });

      expect(await prisma.alertaFrio.count({ where: { vehiculoId: sensor.vehiculoId } })).toBe(1);
    });

    it("el rango -1 a 5 °C: los extremos exactos están dentro de rango", async () => {
      await configurar(0);
      const { sensor } = await crearVehiculoConSensor();
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -1, fechaHora: enMin(0) });
      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: 5, fechaHora: enMin(1) });
      expect(await prisma.alertaFrio.count({ where: { vehiculoId: sensor.vehiculoId } })).toBe(0);

      await evaluarAlertaTemperatura(prisma, empresaId, sensor, { temperatura: -1.01, fechaHora: enMin(2) });
      expect(await prisma.alertaFrio.count({ where: { vehiculoId: sensor.vehiculoId } })).toBe(1);
    });
  });

  describe("acumularKmPorOdometro", () => {
    async function kmActual(vehiculoId: string) {
      return (await prisma.vehiculo.findUniqueOrThrow({ where: { id: vehiculoId } })).kmActual;
    }

    it("la primera lectura solo fija la base, no suma km", async () => {
      const { vehiculo, sensor } = await crearVehiculoConSensor();
      const r = await acumularKmPorOdometro(prisma, sensor, 48_000_000);

      expect(r).toEqual({ resultado: "BASE", kmAcreditados: 0 });
      expect(await kmActual(vehiculo.id)).toBe(0);
      const fila = await prisma.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id } });
      expect(fila.ultimoOdometroM).toBe(48_000_000);
    });

    it("suma la diferencia en km y conserva el resto de metros para la próxima lectura", async () => {
      const { vehiculo, sensor } = await crearVehiculoConSensor();
      await acumularKmPorOdometro(prisma, sensor, 1_000);
      const r1 = await acumularKmPorOdometro(prisma, sensor, 13_500); // +12.5 km
      expect(r1).toEqual({ resultado: "SUMADO", kmAcreditados: 12 });
      expect(await kmActual(vehiculo.id)).toBe(12);

      // Los 500 m que sobraron no se perdieron: 13.500 -> 14.100 completa 1 km más.
      const r2 = await acumularKmPorOdometro(prisma, sensor, 14_100);
      expect(r2).toEqual({ resultado: "SUMADO", kmAcreditados: 1 });
      expect(await kmActual(vehiculo.id)).toBe(13);
    });

    it("una diferencia menor a 1 km no cambia nada todavía", async () => {
      const { vehiculo, sensor } = await crearVehiculoConSensor();
      await acumularKmPorOdometro(prisma, sensor, 5_000);
      const r = await acumularKmPorOdometro(prisma, sensor, 5_600);

      expect(r.resultado).toBe("SIN_CAMBIO");
      expect(await kmActual(vehiculo.id)).toBe(0);
      const fila = await prisma.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id } });
      expect(fila.ultimoOdometroM).toBe(5_000);
    });

    it("respeta el km que ya tiene el vehículo (corrección manual) y suma encima", async () => {
      const { vehiculo, sensor } = await crearVehiculoConSensor();
      await prisma.vehiculo.update({ where: { id: vehiculo.id }, data: { kmActual: 180_000 } });
      await acumularKmPorOdometro(prisma, sensor, 0);
      await acumularKmPorOdometro(prisma, sensor, 25_000);

      expect(await kmActual(vehiculo.id)).toBe(180_025);
    });

    it("un odómetro que retrocede (reinicio o recambio del equipo) re-sincroniza sin tocar los km", async () => {
      const { vehiculo, sensor } = await crearVehiculoConSensor();
      await acumularKmPorOdometro(prisma, sensor, 90_000);
      const r = await acumularKmPorOdometro(prisma, sensor, 2_000);

      expect(r).toEqual({ resultado: "REBASE", kmAcreditados: 0 });
      expect(await kmActual(vehiculo.id)).toBe(0);
      // Desde la nueva base vuelve a sumar normal.
      await acumularKmPorOdometro(prisma, sensor, 7_000);
      expect(await kmActual(vehiculo.id)).toBe(5);
    });

    it("un salto absurdo entre lecturas no se acredita", async () => {
      const { vehiculo, sensor } = await crearVehiculoConSensor();
      await acumularKmPorOdometro(prisma, sensor, 1_000);
      const r = await acumularKmPorOdometro(prisma, sensor, 1_000 + SALTO_MAXIMO_ODOMETRO_M + 1);

      expect(r.resultado).toBe("REBASE");
      expect(await kmActual(vehiculo.id)).toBe(0);
    });

    it("dos lecturas simultáneas con el mismo odómetro no acreditan los km dos veces", async () => {
      const { vehiculo, sensor } = await crearVehiculoConSensor();
      await acumularKmPorOdometro(prisma, sensor, 0);
      await Promise.all([
        acumularKmPorOdometro(prisma, sensor, 10_000),
        acumularKmPorOdometro(prisma, sensor, 10_000),
        acumularKmPorOdometro(prisma, sensor, 10_000),
      ]);

      expect(await kmActual(vehiculo.id)).toBe(10);
    });

    it("valores inválidos se ignoran", async () => {
      const { vehiculo, sensor } = await crearVehiculoConSensor();
      await acumularKmPorOdometro(prisma, sensor, 1_000);
      expect((await acumularKmPorOdometro(prisma, sensor, NaN)).resultado).toBe("SIN_CAMBIO");
      expect((await acumularKmPorOdometro(prisma, sensor, -5)).resultado).toBe("SIN_CAMBIO");
      expect(await kmActual(vehiculo.id)).toBe(0);
    });
  });
});
