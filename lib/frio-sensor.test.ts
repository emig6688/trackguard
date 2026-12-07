import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  evaluarAlertaTemperatura,
  evaluarSensorSinTemperatura,
  resolverSensorSinSenal,
  revisarSensoresSinSenal,
} from "@/lib/frio";
import { obtenerPanelCalidad, obtenerResumenFrio } from "@/lib/calidad";
import { estadoConexion } from "@/lib/telemetria-frio";
import { crearEmpresaDePrueba, crearUsuarioDePrueba, borrarEmpresaDePrueba } from "@/lib/test-fixtures";
import type { ScopedPrismaClient } from "@/lib/tenant-prisma";

const AHORA = new Date("2026-12-07T18:00:00Z");
const hace = (min: number) => new Date(AHORA.getTime() - min * 60000);
const sufijo = () => Math.random().toString(36).slice(2, 8).toUpperCase();

describe("alertas de falla del sensor de frío", () => {
  let empresaId: string;
  let prisma: ScopedPrismaClient;
  const usuarios: Record<string, string> = {};

  beforeAll(async () => {
    ({ empresaId, prisma } = await crearEmpresaDePrueba("frio-sensor"));
    for (const rol of ["ADMIN", "ENCARGADO_MANTENIMIENTO", "ENCARGADO_LOGISTICA", "GERENTE"] as const) {
      usuarios[rol] = (await crearUsuarioDePrueba(empresaId, rol)).id;
    }
  });

  afterAll(async () => {
    await borrarEmpresaDePrueba(empresaId);
  });

  async function crearEquipo(ultimaLecturaEn: Date | null, extra: { activo?: boolean } = {}) {
    const vehiculo = await prisma.vehiculo.create({
      data: { empresaId, patente: `TSTSEN${sufijo()}`, marca: "T", modelo: "T", tieneSensorFrio: true },
    });
    const sensor = await prisma.sensorFrio.create({
      data: { empresaId, vehiculoId: vehiculo.id, dispositivoId: `dev-${sufijo()}`, ultimaLecturaEn, ...extra },
    });
    return { vehiculo, equipo: { id: sensor.id, vehiculoId: vehiculo.id } };
  }

  const avisos = (patente: string) =>
    prisma.notificacion.findMany({ where: { titulo: { contains: patente } }, orderBy: { createdAt: "asc" } });
  const alertas = (vehiculoId: string) => prisma.alertaFrio.findMany({ where: { vehiculoId } });

  it("sin reglas cargadas avisa a administrador, mantenimiento y logística, una sola vez", async () => {
    const { vehiculo } = await crearEquipo(hace(75));

    await revisarSensoresSinSenal({ ahora: AHORA, empresaId });
    await revisarSensoresSinSenal({ ahora: AHORA, empresaId });

    expect(await alertas(vehiculo.id)).toHaveLength(1);
    const enviados = await avisos(vehiculo.patente);
    expect(enviados.map((n) => n.usuarioId).sort()).toEqual(
      [usuarios.ADMIN, usuarios.ENCARGADO_MANTENIMIENTO, usuarios.ENCARGADO_LOGISTICA].sort()
    );
    expect(enviados[0].tipo).toBe("SENSOR_FRIO_SIN_SENAL");
  });

  it("no alerta antes del tiempo, ni sin haber reportado nunca, ni con el sensor desactivado", async () => {
    const reciente = await crearEquipo(hace(59));
    const nuevo = await crearEquipo(null);
    const apagado = await crearEquipo(hace(500), { activo: false });

    await revisarSensoresSinSenal({ ahora: AHORA, empresaId });

    for (const { vehiculo } of [reciente, nuevo, apagado]) {
      expect(await alertas(vehiculo.id)).toHaveLength(0);
    }
  });

  it("respeta el tiempo configurado por la empresa", async () => {
    await prisma.empresa.update({ where: { id: empresaId }, data: { minutosSinSenalFrio: 120 } });
    const { vehiculo } = await crearEquipo(hace(90));

    await revisarSensoresSinSenal({ ahora: AHORA, empresaId });
    expect(await alertas(vehiculo.id)).toHaveLength(0);

    await prisma.empresa.update({ where: { id: empresaId }, data: { minutosSinSenalFrio: 60 } });
    await revisarSensoresSinSenal({ ahora: AHORA, empresaId });
    expect(await alertas(vehiculo.id)).toHaveLength(1);
  });

  it("un reporte atrasado no la cierra; uno actual la cierra y avisa la recuperación", async () => {
    const { vehiculo, equipo } = await crearEquipo(hace(300));
    await revisarSensoresSinSenal({ ahora: AHORA, empresaId });

    await resolverSensorSinSenal(prisma, empresaId, equipo, hace(200), AHORA);
    expect((await alertas(vehiculo.id))[0].resuelta).toBe(false);

    await resolverSensorSinSenal(prisma, empresaId, equipo, hace(1), AHORA);
    expect((await alertas(vehiculo.id))[0].resuelta).toBe(true);
    const enviados = await avisos(vehiculo.patente);
    expect(enviados.filter((n) => n.titulo.startsWith("Sensor de frío reconectado"))).toHaveLength(3);
  });

  it("sin temperatura: alerta recién a los 30 min, una vez, y se cierra con la primera lectura válida", async () => {
    const { vehiculo, equipo } = await crearEquipo(AHORA);
    const leer = (min: number, temperatura: number | null) =>
      evaluarSensorSinTemperatura(prisma, empresaId, equipo, { temperatura, fechaHora: hace(min) });

    await leer(60, null);
    await leer(45, null);
    expect(await alertas(vehiculo.id)).toHaveLength(0);
    await leer(30, null);
    await leer(25, null);
    expect(await alertas(vehiculo.id)).toHaveLength(1);
    expect(await avisos(vehiculo.patente)).toHaveLength(3);

    await leer(20, 3.2);
    const [alerta] = await alertas(vehiculo.id);
    expect(alerta.resuelta).toBe(true);
    expect(await avisos(vehiculo.patente)).toHaveLength(6);
  });

  it("con la recuperación desactivada cierra la alerta sin avisar", async () => {
    await prisma.empresa.update({
      where: { id: empresaId },
      data: { avisarRecuperacionFrio: false, temperaturaMinimaFrio: -1, temperaturaMaximaFrio: 5, minutosToleranciaFrio: 0 },
    });
    const { vehiculo, equipo } = await crearEquipo(AHORA);

    await evaluarAlertaTemperatura(prisma, empresaId, equipo, { temperatura: 9, fechaHora: hace(10) });
    await evaluarAlertaTemperatura(prisma, empresaId, equipo, { temperatura: 3, fechaHora: hace(5) });

    expect((await alertas(vehiculo.id))[0].resuelta).toBe(true);
    expect(await avisos(vehiculo.patente)).toHaveLength(3); // solo el de apertura
    await prisma.empresa.update({ where: { id: empresaId }, data: { avisarRecuperacionFrio: true } });
  });

  it("una regla propia desactivada se respeta, pero la alerta igual queda registrada", async () => {
    await prisma.reglaNotificacion.create({
      data: { empresaId, tipo: "SENSOR_FRIO_SIN_SENAL", roles: ["ADMIN"], canales: ["EN_APP"], activo: false },
    });
    const { vehiculo } = await crearEquipo(hace(90));

    await revisarSensoresSinSenal({ ahora: AHORA, empresaId });

    expect(await alertas(vehiculo.id)).toHaveLength(1);
    expect(await avisos(vehiculo.patente)).toHaveLength(0);
  });

  it("la falla del sensor aparece como incidente en Calidad sin pintar la franja de temperatura", async () => {
    const { vehiculo } = await crearEquipo(hace(90));
    await revisarSensoresSinSenal({ ahora: AHORA, empresaId });

    const panel = await obtenerPanelCalidad(prisma, empresaId, AHORA);
    const tarjeta = panel.tarjetas.find((t) => t.vehiculo.id === vehiculo.id)!;
    expect(tarjeta.incidentes[0].tipo).toBe("SENSOR_FRIO_SIN_SENAL");
    expect(tarjeta.franjaTemperatura.some((t) => t.estado === "ALERTA")).toBe(false);
  });

  it("'sin señal' en pantalla usa el mismo tiempo que el aviso", () => {
    expect(estadoConexion(hace(90), AHORA).estado).toBe("SIN_SENAL");
    expect(estadoConexion(hace(90), AHORA, 120).estado).toBe("DEMORADO");
    expect(estadoConexion(hace(20), AHORA, 15).estado).toBe("SIN_SENAL");
  });

  it("el resumen del Dashboard dice lo mismo que el panel de Calidad y omite los desactivados", async () => {
    const { vehiculo: apagado } = await crearEquipo(hace(5), { activo: false });

    const panel = await obtenerPanelCalidad(prisma, empresaId, AHORA);
    const resumen = await obtenerResumenFrio(prisma, empresaId, AHORA);

    const deCalidad = panel.tarjetas
      .filter((t) => t.sensorActivo)
      .map((t) => [t.vehiculo.patente, t.estado.nivel, t.estado.detalle]);
    expect(deCalidad.length).toBeGreaterThan(0);
    expect(resumen.camiones.map((c) => [c.vehiculo.patente, c.estado.nivel, c.estado.detalle])).toEqual(deCalidad);
    expect(resumen.camiones.map((c) => c.vehiculo.id)).not.toContain(apagado.id);
    expect(resumen.control).toEqual(panel.control);
  });
});
