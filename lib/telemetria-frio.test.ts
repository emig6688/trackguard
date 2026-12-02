import { describe, it, expect } from "vitest";
import {
  aNumero,
  normalizarTemperatura,
  parsearEntradas,
  resolverEquipoEncendido,
  parsearFechaHora,
  fechaDeReporte,
  temperaturaVigente,
  estadoConexion,
  agruparLecturas,
  textoMinutos,
  conHuecos,
  textoDuracion,
} from "@/lib/telemetria-frio";

describe("lib/telemetria-frio.ts", () => {
  describe("aNumero", () => {
    it("acepta números y texto numérico (con coma decimal)", () => {
      expect(aNumero(23.5)).toBe(23.5);
      expect(aNumero("23.5")).toBe(23.5);
      expect(aNumero(" -4,2 ")).toBe(-4.2);
    });

    it("textos de 'sin lectura' y valores no numéricos dan null", () => {
      for (const v of ["", "INVALID", "invalid", "NA", "n/a", "null", "abc", null, undefined, NaN, Infinity]) {
        expect(aNumero(v as never)).toBeNull();
      }
    });
  });

  describe("normalizarTemperatura", () => {
    it("devuelve la temperatura redondeada a 2 decimales", () => {
      expect(normalizarTemperatura(3.456)).toBe(3.46);
      expect(normalizarTemperatura("-18.2")).toBe(-18.2);
    });

    it("descarta el centinela -99 y cualquier valor imposible", () => {
      expect(normalizarTemperatura(-99)).toBeNull();
      expect(normalizarTemperatura("-99")).toBeNull();
      expect(normalizarTemperatura(-60.01)).toBeNull();
      expect(normalizarTemperatura(80.01)).toBeNull();
      expect(normalizarTemperatura(255)).toBeNull();
    });

    it("acepta los extremos creíbles", () => {
      expect(normalizarTemperatura(-60)).toBe(-60);
      expect(normalizarTemperatura(80)).toBe(80);
    });

    it("aplica el divisor de escala antes de validar (equipo que manda décimas)", () => {
      expect(normalizarTemperatura(235, 10)).toBe(23.5);
      expect(normalizarTemperatura(-30, 10)).toBe(-3);
      // El centinela ×10 también queda descartado.
      expect(normalizarTemperatura(-990, 10)).toBeNull();
    });

    it("ignora un divisor inválido", () => {
      expect(normalizarTemperatura(5, 0)).toBe(5);
      expect(normalizarTemperatura(5, -2)).toBe(5);
      expect(normalizarTemperatura(5, NaN)).toBe(5);
    });

    it("sin valor da null", () => {
      expect(normalizarTemperatura(null)).toBeNull();
      expect(normalizarTemperatura(undefined)).toBeNull();
      expect(normalizarTemperatura("")).toBeNull();
    });
  });

  describe("parsearEntradas / resolverEquipoEncendido", () => {
    it("parsea la máscara como entero, decimal en texto o 0xHH", () => {
      expect(parsearEntradas(165)).toBe(165);
      expect(parsearEntradas("165")).toBe(165);
      expect(parsearEntradas("0xA5")).toBe(165);
      expect(parsearEntradas("A5")).toBeNull(); // sin prefijo es ambiguo: no se adivina
      expect(parsearEntradas(256)).toBeNull();
      expect(parsearEntradas(-1)).toBeNull();
      expect(parsearEntradas(null)).toBeNull();
    });

    it("lee el bit de la entrada cableada (IN0 = bit 0)", () => {
      // 0b0000_0010: solo IN1 en alto
      expect(resolverEquipoEncendido(2, 1, false)).toBe(true);
      expect(resolverEquipoEncendido(2, 0, false)).toBe(false);
    });

    it("la ignición (bit 7) no se confunde con una entrada", () => {
      // 0b1000_0000: solo la ignición
      expect(resolverEquipoEncendido(128, 0, false)).toBe(false);
      expect(resolverEquipoEncendido(128, 6, false)).toBe(false);
    });

    it("con señal invertida, nivel bajo = encendido", () => {
      expect(resolverEquipoEncendido(2, 1, true)).toBe(false);
      expect(resolverEquipoEncendido(0, 1, true)).toBe(true);
    });

    it("sin máscara o sin entrada configurada, no se sabe (null)", () => {
      expect(resolverEquipoEncendido(null, 1, false)).toBeNull();
      expect(resolverEquipoEncendido(2, null, false)).toBeNull();
      expect(resolverEquipoEncendido(2, 7, false)).toBeNull();
      expect(resolverEquipoEncendido(2, -1, false)).toBeNull();
    });
  });

  describe("fechas", () => {
    const ahora = new Date("2026-12-02T12:00:00Z");

    it("parsea ISO, segundos y milisegundos", () => {
      expect(parsearFechaHora("2026-12-02T11:00:00Z")?.toISOString()).toBe("2026-12-02T11:00:00.000Z");
      const segundos = Date.parse("2026-12-02T11:20:00Z") / 1000;
      expect(parsearFechaHora(segundos)?.toISOString()).toBe("2026-12-02T11:20:00.000Z");
      expect(parsearFechaHora(segundos * 1000)?.toISOString()).toBe("2026-12-02T11:20:00.000Z");
      expect(parsearFechaHora(segundos + 0.5)?.getTime()).toBe(segundos * 1000 + 500);
    });

    it("fechas inválidas dan null", () => {
      expect(parsearFechaHora("no es fecha")).toBeNull();
      expect(parsearFechaHora(0)).toBeNull();
      expect(parsearFechaHora(-5)).toBeNull();
      expect(parsearFechaHora(undefined)).toBeNull();
    });

    it("fechaDeReporte usa 'ahora' si falta la hora y acota relojes adelantados", () => {
      expect(fechaDeReporte(null, ahora)).toBe(ahora);
      const pasada = new Date("2026-12-02T10:00:00Z");
      expect(fechaDeReporte(pasada, ahora)).toBe(pasada);
      expect(fechaDeReporte(new Date("2026-12-02T12:04:00Z"), ahora).toISOString()).toBe("2026-12-02T12:04:00.000Z");
      expect(fechaDeReporte(new Date("2026-12-02T13:00:00Z"), ahora)).toBe(ahora);
    });
  });

  describe("temperaturaVigente", () => {
    it("descarta la temperatura si la muestra del sensor es vieja", () => {
      expect(temperaturaVigente(4, 30)).toBe(4);
      expect(temperaturaVigente(4, 300)).toBe(4);
      expect(temperaturaVigente(4, 301)).toBeNull();
      expect(temperaturaVigente(4, undefined)).toBe(4);
      expect(temperaturaVigente(null, 10)).toBeNull();
    });
  });

  describe("estadoConexion", () => {
    const ahora = new Date("2026-12-02T12:00:00Z");
    const haceMin = (m: number) => new Date(ahora.getTime() - m * 60000);

    it("sin lecturas es SIN_DATOS", () => {
      expect(estadoConexion(null, ahora)).toEqual({ estado: "SIN_DATOS", minutosSinLectura: null });
    });

    it("según los minutos sin lectura", () => {
      expect(estadoConexion(haceMin(0), ahora).estado).toBe("EN_LINEA");
      expect(estadoConexion(haceMin(15), ahora).estado).toBe("EN_LINEA");
      expect(estadoConexion(haceMin(16), ahora).estado).toBe("DEMORADO");
      expect(estadoConexion(haceMin(60), ahora).estado).toBe("DEMORADO");
      expect(estadoConexion(haceMin(61), ahora).estado).toBe("SIN_SENAL");
      expect(estadoConexion(haceMin(61), ahora).minutosSinLectura).toBe(61);
    });

    it("una lectura 'del futuro' no da minutos negativos", () => {
      expect(estadoConexion(new Date(ahora.getTime() + 60000), ahora).minutosSinLectura).toBe(0);
    });
  });

  describe("textoMinutos", () => {
    it("formatea minutos, horas y días", () => {
      expect(textoMinutos(0)).toBe("menos de 1 min");
      expect(textoMinutos(7)).toBe("7 min");
      expect(textoMinutos(125)).toBe("2 h 5 min");
      expect(textoMinutos(60 * 72)).toBe("3 días");
    });
  });

  describe("agruparLecturas", () => {
    it("agrupa por balde con promedio, mínimo y máximo, e ignora lecturas sin temperatura", () => {
      const base = new Date("2026-12-02T10:00:00Z").getTime();
      const puntos = agruparLecturas(
        [
          { fechaHora: new Date(base + 1 * 60000), temperatura: 2 },
          { fechaHora: new Date(base + 3 * 60000), temperatura: 4 },
          { fechaHora: new Date(base + 4 * 60000), temperatura: null },
          { fechaHora: new Date(base + 6 * 60000), temperatura: -1 },
        ],
        5
      );
      expect(puntos).toHaveLength(2);
      expect(puntos[0]).toMatchObject({ promedio: 3, minimo: 2, maximo: 4 });
      expect(puntos[1]).toMatchObject({ promedio: -1, minimo: -1, maximo: -1 });
      expect(puntos[0].inicio.getTime()).toBeLessThan(puntos[1].inicio.getTime());
    });

    it("sin lecturas devuelve una lista vacía", () => {
      expect(agruparLecturas([], 5)).toEqual([]);
    });
  });

  describe("conHuecos", () => {
    const base = new Date("2026-12-02T10:00:00Z").getTime();
    const punto = (minutos: number, promedio: number) => ({
      inicio: new Date(base + minutos * 60000),
      promedio,
      minimo: promedio,
      maximo: promedio,
    });

    it("no agrega nada si los puntos son consecutivos", () => {
      const r = conHuecos([punto(0, 2), punto(5, 3), punto(10, 4)], 5);
      expect(r).toHaveLength(3);
      expect(r.every((p) => p.promedio != null)).toBe(true);
    });

    it("inserta un punto vacío cuando hay un hueco grande, para cortar la línea", () => {
      const r = conHuecos([punto(0, 2), punto(60, 3)], 5);
      expect(r).toHaveLength(3);
      expect(r[1].promedio).toBeNull();
      expect(r[1].t).toBe(base + 5 * 60000);
      expect(r[2].promedio).toBe(3);
    });

    it("un hueco chico (hasta 3 baldes) no corta la línea", () => {
      expect(conHuecos([punto(0, 2), punto(15, 3)], 5)).toHaveLength(2);
      expect(conHuecos([punto(0, 2), punto(20, 3)], 5)).toHaveLength(3);
    });
  });

  describe("textoDuracion", () => {
    it("formatea la diferencia entre dos fechas", () => {
      expect(textoDuracion(new Date("2026-12-02T10:00:00Z"), new Date("2026-12-02T10:42:00Z"))).toBe("42 min");
      expect(textoDuracion(new Date("2026-12-02T10:00:00Z"), new Date("2026-12-02T09:00:00Z"))).toBe("menos de 1 min");
    });
  });
});
