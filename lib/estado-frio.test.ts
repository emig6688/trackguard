import { describe, it, expect } from "vitest";
import { armarFranjaEquipo, armarFranjaTemperatura, evaluarEstadoFrio } from "./estado-frio";
import { formatearFechaHora, formatearHora } from "./fecha";

const AHORA = new Date(Date.UTC(2026, 11, 7, 20, 46, 39));
const hace = (min: number) => new Date(AHORA.getTime() - min * 60000);
const rango = { minimo: -1, maximo: 5 };

const base = {
  sensorActivo: true,
  conexion: { estado: "EN_LINEA" as const, minutosSinLectura: 1 },
  ultimaLectura: { temperatura: 3 },
  rango,
  alertaAbiertaDesde: null,
  incidentes24h: 0,
  ahora: AHORA,
};

describe("evaluarEstadoFrio", () => {
  it("en rango, reportando y sin incidentes: OK", () => {
    expect(evaluarEstadoFrio(base).nivel).toBe("OK");
  });

  it("una alerta abierta gana a todo, incluso sin señal", () => {
    const estado = evaluarEstadoFrio({
      ...base,
      alertaAbiertaDesde: hace(30),
      conexion: { estado: "SIN_SENAL", minutosSinLectura: 70 },
    });
    expect(estado.nivel).toBe("PROBLEMA");
    expect(estado.detalle).toContain("30 min");
    expect(estado.detalle).toContain("no reporta");
  });

  it("distingue sin señal, fuera de rango sin alerta, sensor perdido y demora", () => {
    expect(evaluarEstadoFrio({ ...base, conexion: { estado: "SIN_SENAL", minutosSinLectura: 90 } }).nivel).toBe(
      "SIN_SENAL"
    );
    expect(evaluarEstadoFrio({ ...base, ultimaLectura: { temperatura: 8 } }).titulo).toBe("Salió del rango");
    expect(evaluarEstadoFrio({ ...base, ultimaLectura: { temperatura: null } }).titulo).toBe(
      "Sin lectura de temperatura"
    );
    expect(evaluarEstadoFrio({ ...base, conexion: { estado: "DEMORADO", minutosSinLectura: 20 } }).nivel).toBe(
      "ATENCION"
    );
  });

  it("si ahora está bien pero hubo incidentes, lo dice", () => {
    expect(evaluarEstadoFrio({ ...base, incidentes24h: 2 }).nivel).toBe("HUBO");
  });

  it("sensor desactivado o sin lecturas", () => {
    expect(evaluarEstadoFrio({ ...base, sensorActivo: false }).nivel).toBe("INACTIVO");
    expect(evaluarEstadoFrio({ ...base, ultimaLectura: null }).nivel).toBe("SIN_DATOS");
  });
});

describe("franjas de las últimas horas", () => {
  const desde = hace(240);

  it("marca en rango, salida breve, sin datos y alerta (4 tramos de 1 h)", () => {
    const franja = armarFranjaTemperatura(
      [
        { fechaHora: hace(220), temperatura: 3 },
        { fechaHora: hace(160), temperatura: 7 },
        { fechaHora: hace(30), temperatura: 9 },
      ],
      [{ abiertaEn: hace(40), resueltaEn: null }],
      rango,
      desde,
      AHORA,
      4
    );
    expect(franja.map((t) => t.estado)).toEqual(["OK", "FUERA_BREVE", "SIN_DATOS", "ALERTA"]);
  });

  it("incluye la lectura justo en el límite final", () => {
    const franja = armarFranjaTemperatura([{ fechaHora: AHORA, temperatura: 3 }], [], rango, desde, AHORA, 4);
    expect(franja[3].estado).toBe("OK");
  });

  it("en el equipo de frío gana lo que más se repitió", () => {
    const franja = armarFranjaEquipo(
      [
        { fechaHora: hace(100), equipoEncendido: false },
        { fechaHora: hace(50), equipoEncendido: true },
        { fechaHora: hace(40), equipoEncendido: true },
        { fechaHora: hace(30), equipoEncendido: false },
      ],
      desde,
      AHORA,
      4
    );
    expect(franja.map((t) => t.estado)).toEqual(["SIN_DATOS", "SIN_DATOS", "APAGADO", "ENCENDIDO"]);
  });
});

describe("horas en formato de 24 h", () => {
  it("muestra las 17:46 como 17:46, no como 05:46", () => {
    expect(formatearHora(AHORA)).toBe("17:46");
    expect(formatearFechaHora(AHORA)).toContain("17:46:39");
  });

  it("la medianoche es 00, no 24", () => {
    expect(formatearHora(new Date(Date.UTC(2026, 11, 8, 3, 5)))).toBe("00:05");
  });
});
