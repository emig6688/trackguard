import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { prisma } from "@/lib/prisma";
import { crearEmpresaDePrueba, borrarEmpresaDePrueba } from "@/lib/test-fixtures";
import type { ScopedPrismaClient } from "@/lib/tenant-prisma";
import { POST } from "./route";

const SECRETO = "secreto-de-prueba-telemetria";

function sufijoCorto() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function pedido(cuerpo: unknown, opciones: { auth?: string | null; textoCrudo?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const auth = opciones.auth === undefined ? `Bearer ${SECRETO}` : opciones.auth;
  if (auth) headers.authorization = auth;
  return new Request("http://localhost/api/telemetria/frio", {
    method: "POST",
    headers,
    body: opciones.textoCrudo ?? JSON.stringify(cuerpo),
  });
}

describe("POST /api/telemetria/frio", () => {
  let empresaId: string;
  let scoped: ScopedPrismaClient;
  const dispositivosCapturados: string[] = [];
  const entornoOriginal = { ...process.env };

  beforeAll(async () => {
    const empresa = await crearEmpresaDePrueba("telemetria-frio");
    empresaId = empresa.empresaId;
    scoped = empresa.prisma;
  });

  afterAll(async () => {
    await prisma.telemetriaCruda.deleteMany({ where: { dispositivoId: { in: dispositivosCapturados } } });
    await borrarEmpresaDePrueba(empresaId);
  });

  afterEach(() => {
    process.env = { ...entornoOriginal };
    process.env.TELEMETRIA_FRIO_SECRET = SECRETO;
  });

  beforeAll(() => {
    process.env.TELEMETRIA_FRIO_SECRET = SECRETO;
  });

  async function crearVehiculoConSensor(extra: { entradaEquipoFrio?: number; equipoFrioInvertido?: boolean } = {}) {
    const vehiculo = await scoped.vehiculo.create({
      data: {
        empresaId,
        patente: `TSTTEL${sufijoCorto()}`,
        marca: "Test",
        modelo: "Test",
        tieneSensorFrio: true,
      },
    });
    const dispositivoId = `imei-${sufijoCorto()}`;
    const sensor = await scoped.sensorFrio.create({
      data: { empresaId, vehiculoId: vehiculo.id, dispositivoId, ...extra },
    });
    return { vehiculo, sensor, dispositivoId };
  }

  const ISO = (min: number) => new Date(Date.UTC(2026, 11, 2, 10, min, 0)).toISOString();

  describe("autenticación y validación", () => {
    it("sin secreto configurado en el servidor, rechaza todo (fail-closed)", async () => {
      delete process.env.TELEMETRIA_FRIO_SECRET;
      const res = await POST(pedido({ dispositivoId: "x" }));
      expect(res.status).toBe(401);
    });

    it("sin el header correcto responde 401 y no guarda nada", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      const res = await POST(pedido({ dispositivoId, temperatura: 3 }, { auth: "Bearer otro" }));
      expect(res.status).toBe(401);
      expect(await scoped.lecturaFrio.count({ where: { vehiculoId: vehiculo.id } })).toBe(0);
    });

    it("un cuerpo que no es JSON responde 400", async () => {
      const res = await POST(pedido(null, { textoCrudo: "esto no es json" }));
      expect(res.status).toBe(400);
    });

    it("un cuerpo sin dispositivoId responde 400", async () => {
      const res = await POST(pedido({ temperatura: 3 }));
      expect(res.status).toBe(400);
    });

    it("un dispositivo desconocido responde 404", async () => {
      const res = await POST(pedido({ dispositivoId: `no-existe-${sufijoCorto()}`, temperatura: 3 }));
      expect(res.status).toBe(404);
    });

    it("un sensor desactivado responde 404", async () => {
      const { dispositivoId, sensor } = await crearVehiculoConSensor();
      await scoped.sensorFrio.update({ where: { id: sensor.id }, data: { activo: false } });
      const res = await POST(pedido({ dispositivoId, temperatura: 3 }));
      expect(res.status).toBe(404);
    });

    it("acepta un dispositivoId numérico (Flespi puede mandarlo como número)", async () => {
      const vehiculo = await scoped.vehiculo.create({
        data: { empresaId, patente: `TSTNUM${sufijoCorto()}`, marca: "T", modelo: "T", tieneSensorFrio: true },
      });
      const numerico = String(900000000000000 + Math.floor(Math.random() * 99999999));
      await scoped.sensorFrio.create({ data: { empresaId, vehiculoId: vehiculo.id, dispositivoId: numerico } });

      const res = await POST(pedido({ dispositivoId: Number(numerico), temperatura: 3, fechaHora: ISO(0) }));
      expect(res.status).toBe(200);
    });
  });

  describe("temperatura", () => {
    it("guarda una lectura válida y actualiza la última lectura del sensor", async () => {
      const { dispositivoId, vehiculo, sensor } = await crearVehiculoConSensor();
      const res = await POST(pedido({ dispositivoId, temperatura: 3.5, fechaHora: ISO(0) }));
      expect(res.status).toBe(200);

      const lecturas = await scoped.lecturaFrio.findMany({ where: { vehiculoId: vehiculo.id } });
      expect(lecturas).toHaveLength(1);
      expect(lecturas[0].temperatura?.toNumber()).toBe(3.5);
      const fila = await scoped.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id } });
      expect(fila.ultimaLecturaEn?.toISOString()).toBe(ISO(0));
    });

    it("el centinela -99 se guarda como 'sin lectura' y NO dispara una alerta", async () => {
      await scoped.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -1, temperaturaMaximaFrio: 5, minutosToleranciaFrio: 0 },
      });
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      const res = await POST(pedido({ dispositivoId, temperatura: -99, fechaHora: ISO(0) }));
      expect(res.status).toBe(200);

      const lectura = await scoped.lecturaFrio.findFirstOrThrow({ where: { vehiculoId: vehiculo.id } });
      expect(lectura.temperatura).toBeNull();
      expect(await scoped.alertaFrio.count({ where: { vehiculoId: vehiculo.id } })).toBe(0);
    });

    it("'INVALID' y el texto vacío también son 'sin lectura'", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await POST(pedido({ dispositivoId, temperatura: "INVALID", fechaHora: ISO(0) }));
      await POST(pedido({ dispositivoId, temperatura: "", fechaHora: ISO(1) }));
      await POST(pedido({ dispositivoId, temperatura: null, fechaHora: ISO(2) }));

      const lecturas = await scoped.lecturaFrio.findMany({ where: { vehiculoId: vehiculo.id } });
      expect(lecturas).toHaveLength(3);
      expect(lecturas.every((l) => l.temperatura === null)).toBe(true);
    });

    it("una temperatura como texto se interpreta como número", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await POST(pedido({ dispositivoId, temperatura: "2.25", fechaHora: ISO(0) }));
      const lectura = await scoped.lecturaFrio.findFirstOrThrow({ where: { vehiculoId: vehiculo.id } });
      expect(lectura.temperatura?.toNumber()).toBe(2.25);
    });

    it("aplica TELEMETRIA_FRIO_ESCALA_TEMP cuando el equipo manda décimas de grado", async () => {
      process.env.TELEMETRIA_FRIO_ESCALA_TEMP = "10";
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await POST(pedido({ dispositivoId, temperatura: 35, fechaHora: ISO(0) }));
      const lectura = await scoped.lecturaFrio.findFirstOrThrow({ where: { vehiculoId: vehiculo.id } });
      expect(lectura.temperatura?.toNumber()).toBe(3.5);
    });

    it("una muestra del sensor de más de 5 minutos de antigüedad se descarta", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await POST(pedido({ dispositivoId, temperatura: 3, edadSensorSeg: 600, fechaHora: ISO(0) }));
      const lectura = await scoped.lecturaFrio.findFirstOrThrow({ where: { vehiculoId: vehiculo.id } });
      expect(lectura.temperatura).toBeNull();
    });

    it("dos reportes seguidos con la misma muestra del sensor se guardan los dos", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await POST(pedido({ dispositivoId, temperatura: 3, edadSensorSeg: 10, fechaHora: ISO(0) }));
      await POST(pedido({ dispositivoId, temperatura: 3, edadSensorSeg: 70, fechaHora: ISO(1) }));
      expect(await scoped.lecturaFrio.count({ where: { vehiculoId: vehiculo.id } })).toBe(2);
    });

    it("la alerta respeta los minutos de tolerancia de la empresa", async () => {
      await scoped.empresa.update({
        where: { id: empresaId },
        data: { temperaturaMinimaFrio: -1, temperaturaMaximaFrio: 5, minutosToleranciaFrio: 5 },
      });
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await POST(pedido({ dispositivoId, temperatura: 9, fechaHora: ISO(0) }));
      await POST(pedido({ dispositivoId, temperatura: 9, fechaHora: ISO(3) }));
      expect(await scoped.alertaFrio.count({ where: { vehiculoId: vehiculo.id } })).toBe(0);

      await POST(pedido({ dispositivoId, temperatura: 9, fechaHora: ISO(6) }));
      expect(await scoped.alertaFrio.count({ where: { vehiculoId: vehiculo.id } })).toBe(1);
    });
  });

  describe("equipo de frío", () => {
    it("resuelve el estado desde la máscara de entradas según la entrada cableada", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor({ entradaEquipoFrio: 1 });
      await POST(pedido({ dispositivoId, entradas: 2, fechaHora: ISO(0) })); // IN1 en alto
      await POST(pedido({ dispositivoId, entradas: 128, fechaHora: ISO(1) })); // solo ignición

      const [a, b] = await scoped.lecturaFrio.findMany({
        where: { vehiculoId: vehiculo.id },
        orderBy: { fechaHora: "asc" },
      });
      expect(a.equipoEncendido).toBe(true);
      expect(b.equipoEncendido).toBe(false);
    });

    it("con señal invertida, nivel bajo = encendido", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor({
        entradaEquipoFrio: 0,
        equipoFrioInvertido: true,
      });
      await POST(pedido({ dispositivoId, entradas: "0", fechaHora: ISO(0) }));
      const lectura = await scoped.lecturaFrio.findFirstOrThrow({ where: { vehiculoId: vehiculo.id } });
      expect(lectura.equipoEncendido).toBe(true);
    });

    it("sin entrada configurada el estado queda sin dato", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await POST(pedido({ dispositivoId, entradas: 255, fechaHora: ISO(0) }));
      const lectura = await scoped.lecturaFrio.findFirstOrThrow({ where: { vehiculoId: vehiculo.id } });
      expect(lectura.equipoEncendido).toBeNull();
    });

    it("un equipoEncendido explícito tiene prioridad sobre la máscara", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor({ entradaEquipoFrio: 1 });
      await POST(pedido({ dispositivoId, equipoEncendido: false, entradas: 2, fechaHora: ISO(0) }));
      const lectura = await scoped.lecturaFrio.findFirstOrThrow({ where: { vehiculoId: vehiculo.id } });
      expect(lectura.equipoEncendido).toBe(false);
    });
  });

  describe("repetidas y fuera de orden", () => {
    it("una lectura repetida (reintento de Flespi) se confirma sin guardarla dos veces", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      const r1 = await POST(pedido({ dispositivoId, temperatura: 3, fechaHora: ISO(0) }));
      const r2 = await POST(pedido({ dispositivoId, temperatura: 3, fechaHora: ISO(0) }));

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect((await r2.json()).repetida).toBe(true);
      expect(await scoped.lecturaFrio.count({ where: { vehiculoId: vehiculo.id } })).toBe(1);
    });

    it("una lectura más vieja queda en el historial pero no pisa el estado actual ni los km", async () => {
      const { dispositivoId, vehiculo, sensor } = await crearVehiculoConSensor();
      await POST(pedido({ dispositivoId, temperatura: 3, odometroM: 1_000, fechaHora: ISO(10) }));
      await POST(pedido({ dispositivoId, temperatura: 3, odometroM: 6_000, fechaHora: ISO(20) }));
      // Llega tarde una lectura anterior, con un odómetro menor.
      const res = await POST(pedido({ dispositivoId, temperatura: 4, odometroM: 3_000, fechaHora: ISO(15) }));

      expect((await res.json()).fueraDeOrden).toBe(true);
      expect(await scoped.lecturaFrio.count({ where: { vehiculoId: vehiculo.id } })).toBe(3);
      const fila = await scoped.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id } });
      expect(fila.ultimaLecturaEn?.toISOString()).toBe(ISO(20));
      expect(fila.ultimoOdometroM).toBe(6_000);
      expect((await scoped.vehiculo.findUniqueOrThrow({ where: { id: vehiculo.id } })).kmActual).toBe(5);
    });

    it("acepta la hora como segundos desde 1970 (como la manda Flespi)", async () => {
      const { dispositivoId, sensor } = await crearVehiculoConSensor();
      const segundos = Date.parse(ISO(7)) / 1000;
      await POST(pedido({ dispositivoId, temperatura: 3, fechaHora: segundos }));
      const fila = await scoped.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id } });
      expect(fila.ultimaLecturaEn?.toISOString()).toBe(ISO(7));
    });

    it("una hora muy adelantada se acota a 'ahora' en vez de quedar en el futuro", async () => {
      const { dispositivoId, sensor } = await crearVehiculoConSensor();
      const futuro = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
      await POST(pedido({ dispositivoId, temperatura: 3, fechaHora: futuro }));
      const fila = await scoped.sensorFrio.findUniqueOrThrow({ where: { id: sensor.id } });
      expect(fila.ultimaLecturaEn!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    });
  });

  describe("kilómetros", () => {
    it("el odómetro del equipo suma la diferencia al km del vehículo, no el valor absoluto", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await scoped.vehiculo.update({ where: { id: vehiculo.id }, data: { kmActual: 120_000 } });

      await POST(pedido({ dispositivoId, odometroM: 17, fechaHora: ISO(0) })); // el equipo recién instalado
      await POST(pedido({ dispositivoId, odometroM: 42_017, fechaHora: ISO(10) })); // +42 km

      expect((await scoped.vehiculo.findUniqueOrThrow({ where: { id: vehiculo.id } })).kmActual).toBe(120_042);
    });

    it("el odómetro llega también como texto", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await POST(pedido({ dispositivoId, odometroM: "0", fechaHora: ISO(0) }));
      await POST(pedido({ dispositivoId, odometroM: "9000", fechaHora: ISO(5) }));
      expect((await scoped.vehiculo.findUniqueOrThrow({ where: { id: vehiculo.id } })).kmActual).toBe(9);
    });

    it("sigue funcionando el contrato anterior kmOdometro (absoluto, solo si sube)", async () => {
      const { dispositivoId, vehiculo } = await crearVehiculoConSensor();
      await scoped.vehiculo.update({ where: { id: vehiculo.id }, data: { kmActual: 500 } });
      await POST(pedido({ dispositivoId, kmOdometro: 400, fechaHora: ISO(0) }));
      expect((await scoped.vehiculo.findUniqueOrThrow({ where: { id: vehiculo.id } })).kmActual).toBe(500);
      await POST(pedido({ dispositivoId, kmOdometro: 650, fechaHora: ISO(1) }));
      expect((await scoped.vehiculo.findUniqueOrThrow({ where: { id: vehiculo.id } })).kmActual).toBe(650);
    });
  });

  describe("modo captura", () => {
    it("apagado por defecto: no guarda nada en TelemetriaCruda", async () => {
      delete process.env.TELEMETRIA_FRIO_CAPTURA;
      const { dispositivoId } = await crearVehiculoConSensor();
      dispositivosCapturados.push(dispositivoId);
      await POST(pedido({ dispositivoId, temperatura: 3, fechaHora: ISO(0) }));
      expect(await prisma.telemetriaCruda.count({ where: { dispositivoId } })).toBe(0);
    });

    it("encendido, guarda el cuerpo tal cual llegó junto con el resultado", async () => {
      process.env.TELEMETRIA_FRIO_CAPTURA = "1";
      const { dispositivoId } = await crearVehiculoConSensor();
      dispositivosCapturados.push(dispositivoId);
      const cuerpo = { dispositivoId, temperatura: "INVALID", campoRaro: { a: 1 }, fechaHora: ISO(0) };
      await POST(pedido(cuerpo));

      const filas = await prisma.telemetriaCruda.findMany({ where: { dispositivoId } });
      expect(filas).toHaveLength(1);
      expect(filas[0].payload).toEqual(cuerpo);
      expect(filas[0].resultado).toMatch(/^200 /);
    });

    it("también captura los cuerpos que no cumplen el contrato (los que sirven para ajustar el mapeo)", async () => {
      process.env.TELEMETRIA_FRIO_CAPTURA = "1";
      const dispositivoId = `imei-contrato-${sufijoCorto()}`;
      dispositivosCapturados.push(dispositivoId);
      const res = await POST(pedido({ dispositivoId, temperatura: { valor: 3 } }));
      expect(res.status).toBe(400);

      const filas = await prisma.telemetriaCruda.findMany({ where: { dispositivoId } });
      expect(filas).toHaveLength(1);
      expect(filas[0].resultado).toMatch(/^400 /);
    });

    it("no captura los pedidos sin autenticación válida", async () => {
      process.env.TELEMETRIA_FRIO_CAPTURA = "1";
      const dispositivoId = `imei-sinauth-${sufijoCorto()}`;
      dispositivosCapturados.push(dispositivoId);
      await POST(pedido({ dispositivoId, temperatura: 3 }, { auth: "Bearer incorrecto" }));
      expect(await prisma.telemetriaCruda.count({ where: { dispositivoId } })).toBe(0);
    });
  });
});

describe("POST /api/telemetria/frio — formato del HTTP stream de Flespi", () => {
  let empresaId: string;
  let scoped: ScopedPrismaClient;
  const entornoOriginal = { ...process.env };

  beforeAll(async () => {
    process.env.TELEMETRIA_FRIO_SECRET = SECRETO;
    const empresa = await crearEmpresaDePrueba("telemetria-flespi");
    empresaId = empresa.empresaId;
    scoped = empresa.prisma;
  });

  afterAll(async () => {
    process.env = { ...entornoOriginal };
    await borrarEmpresaDePrueba(empresaId);
  });

  async function crear() {
    const vehiculo = await scoped.vehiculo.create({
      data: { empresaId, patente: `TSTFL${sufijoCorto()}`, marca: "T", modelo: "T", tieneSensorFrio: true },
    });
    const dispositivoId = `fl-${sufijoCorto()}`;
    await scoped.sensorFrio.create({ data: { empresaId, vehiculoId: vehiculo.id, dispositivoId } });
    return { vehiculo, dispositivoId };
  }

  const segundos = (min: number) => Date.UTC(2026, 11, 7, 10, min, 0) / 1000;

  it("procesa un arreglo con los nombres de Rinho/Flespi, aunque venga desordenado", async () => {
    const { vehiculo, dispositivoId } = await crear();
    const mensaje = (min: number, extra: Record<string, unknown>) => ({
      ident: dispositivoId,
      timestamp: segundos(min),
      "position.latitude": -31.3685,
      "position.longitude": -64.3116,
      rep_num: 11,
      hum: 81,
      bat: 3010,
      ...extra,
    });

    const res = await POST(
      pedido([mensaje(10, { temp: 3.6, frio: 0, odo: 5_000 }), mensaje(0, { temp: 3.4, frio: 1, odo: 1_000 })])
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recibidos: 2, descartados: 0 });
    const lecturas = await scoped.lecturaFrio.findMany({
      where: { vehiculoId: vehiculo.id },
      orderBy: { fechaHora: "asc" },
    });
    expect(lecturas.map((l) => l.temperatura?.toNumber())).toEqual([3.4, 3.6]);
    expect(lecturas.map((l) => l.equipoEncendido)).toEqual([true, false]);
    expect(lecturas[0].latitud).toBe(-31.3685);
    expect((await scoped.vehiculo.findUniqueOrThrow({ where: { id: vehiculo.id } })).kmActual).toBe(4);
  });

  it("lee los campos propios con el prefijo custom. que les pone Flespi", async () => {
    const { vehiculo, dispositivoId } = await crear();
    const mensaje = (min: number, odo: number) => ({
      ident: dispositivoId,
      timestamp: segundos(min),
      "position.latitude": -31.368467,
      "position.longitude": -64.311563,
      "ain.1": 13.8,
      din: 1,
      "custom.temp": 3.4,
      "custom.hum": 81,
      "custom.bat": 3010,
      "custom.frio": 1,
      "custom.rep_num": 12,
      "custom.odo": odo,
    });

    await POST(pedido([mensaje(0, 1_000), mensaje(5, 8_000)]));

    const lectura = await scoped.lecturaFrio.findFirstOrThrow({ where: { vehiculoId: vehiculo.id } });
    expect(lectura.temperatura?.toNumber()).toBe(3.4);
    expect(lectura.equipoEncendido).toBe(true);
    expect((await scoped.vehiculo.findUniqueOrThrow({ where: { id: vehiculo.id } })).kmActual).toBe(7);
  });

  it("sensor perdido (-99) queda como sin temperatura", async () => {
    const { vehiculo, dispositivoId } = await crear();
    await POST(pedido([{ ident: dispositivoId, timestamp: segundos(0), temp: -99, hum: -99, bat: -99, frio: 1 }]));
    const lectura = await scoped.lecturaFrio.findFirstOrThrow({ where: { vehiculoId: vehiculo.id } });
    expect(lectura.temperatura).toBeNull();
    expect(lectura.equipoEncendido).toBe(true);
  });

  it("un equipo desconocido en el lote no frena al resto: responde 200", async () => {
    const { vehiculo, dispositivoId } = await crear();
    const res = await POST(
      pedido([
        { ident: `no-existe-${sufijoCorto()}`, timestamp: segundos(0), temp: 3 },
        { ident: dispositivoId, timestamp: segundos(1), temp: 3 },
        "basura",
      ])
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recibidos: 3, descartados: 2 });
    expect(await scoped.lecturaFrio.count({ where: { vehiculoId: vehiculo.id } })).toBe(1);
  });
});
