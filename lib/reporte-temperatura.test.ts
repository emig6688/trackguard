import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createElement } from "react";
import { renderToBuffer, type DocumentProps } from "@react-pdf/renderer";
import { obtenerDatosReporteTemperatura, periodoDelReporte } from "@/lib/reporte-temperatura";
import { ReporteTemperaturaDocument } from "@/lib/pdf/reporte-temperatura";
import { crearEmpresaDePrueba, borrarEmpresaDePrueba } from "@/lib/test-fixtures";
import type { ScopedPrismaClient } from "@/lib/tenant-prisma";

const AHORA = new Date("2026-12-07T18:00:00Z"); // 15:00 en Argentina

describe("periodoDelReporte", () => {
  it("toma los días completos en hora argentina y no pasa de ahora", () => {
    expect(periodoDelReporte("2026-12-01", "2026-12-02", AHORA)).toEqual({
      desde: new Date("2026-12-01T03:00:00Z"),
      hasta: new Date("2026-12-03T02:59:59.999Z"),
    });
    expect(periodoDelReporte("2026-12-07", "2026-12-07", AHORA)).toMatchObject({ hasta: AHORA });
  });

  it("rechaza fechas faltantes, invertidas, futuras o de más de 31 días", () => {
    for (const [d, h] of [
      [null, "2026-12-01"],
      ["2026-12-05", "2026-12-01"],
      ["2027-01-01", "2027-01-02"],
      ["2026-10-01", "2026-12-01"],
      ["ayer", "hoy"],
    ] as const) {
      expect(periodoDelReporte(d, h, AHORA)).toHaveProperty("error");
    }
  });
});

describe("informe de temperatura", () => {
  let empresaId: string;
  let prisma: ScopedPrismaClient;
  let vehiculoId: string;
  const desde = new Date("2026-12-06T03:00:00Z");
  const hasta = new Date("2026-12-06T07:00:00Z"); // 4 horas

  beforeAll(async () => {
    ({ empresaId, prisma } = await crearEmpresaDePrueba("reporte-frio"));
    await prisma.empresa.update({
      where: { id: empresaId },
      data: { temperaturaMinimaFrio: -1, temperaturaMaximaFrio: 5 },
    });
    const vehiculo = await prisma.vehiculo.create({
      data: { empresaId, patente: "TSTPDF01", marca: "T", modelo: "T", tieneSensorFrio: true },
    });
    vehiculoId = vehiculo.id;
    const sensor = await prisma.sensorFrio.create({
      data: { empresaId, vehiculoId, dispositivoId: `pdf-${Date.now()}` },
    });
    const en = (min: number) => new Date(desde.getTime() + min * 60000);
    await prisma.lecturaFrio.createMany({
      data: (
        [
          [10, 2],
          [20, 4],
          [70, 9],
          [80, null],
          [190, 3],
        ] as const
      ).map(([min, temperatura]) => ({
        empresaId,
        sensorFrioId: sensor.id,
        vehiculoId,
        fechaHora: en(min),
        temperatura,
      })),
    });
    await prisma.alertaFrio.create({
      data: {
        empresaId,
        sensorFrioId: sensor.id,
        vehiculoId,
        tipo: "TEMPERATURA_FUERA_DE_RANGO",
        createdAt: en(70),
        resuelta: true,
        resueltaEn: en(100),
      },
    });
  });

  afterAll(async () => {
    await borrarEmpresaDePrueba(empresaId);
  });

  it("resume lecturas, porcentaje en rango, horas sin datos e incidentes", async () => {
    const datos = (await obtenerDatosReporteTemperatura(prisma, empresaId, vehiculoId, desde, hasta))!;
    expect(datos).toMatchObject({
      lecturas: 5,
      lecturasConTemperatura: 4,
      porcentajeEnRango: 75,
      minima: 2,
      maxima: 9,
      promedio: 4.5,
      horasTotales: 4,
      horasSinDatos: 1,
    });
    expect(datos.incidentes).toHaveLength(1);
  });

  it("genera un PDF, con datos y también vacío", async () => {
    const datos = (await obtenerDatosReporteTemperatura(prisma, empresaId, vehiculoId, desde, hasta))!;
    for (const caso of [datos, { ...datos, horas: [], incidentes: [] }]) {
      const documento = createElement(ReporteTemperaturaDocument, { datos: caso, generadoEn: AHORA });
      const pdf = await renderToBuffer(documento as unknown as React.ReactElement<DocumentProps>);
      expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    }
  });

  it("un vehículo de otra empresa no se puede pedir", async () => {
    expect(await obtenerDatosReporteTemperatura(prisma, empresaId, "no-existe", desde, hasta)).toBeNull();
  });
});
