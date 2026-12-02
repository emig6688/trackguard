// Simulador del webhook de Flespi: manda tramas sintéticas a
// /api/telemetria/frio para probar la ingesta, las alertas, el km y la
// pantalla Calidad SIN un camión real. Incluye los casos malos que se esperan
// del hardware real (sensor perdido, centinelas, reintentos, lotes
// desordenados, odómetro que se reinicia).
//
// Uso:
//   npx tsx scripts/simular-telemetria-frio.ts --dispositivo=<id> [--url=http://localhost:3000] [--escenario=viaje|casos-malos|todos]
//
// Requisitos:
//   - TELEMETRIA_FRIO_SECRET en el entorno (.env), el mismo que usa el servidor al que apunta.
//   - Un vehículo con sensor dado de alta cuyo "ID de dispositivo" sea el de --dispositivo
//     (Mantenedor → Vehículos → ficha → Sensor de frío). Para ver el estado del equipo,
//     configurá además "Entrada del equipo de frío = IN1".
//   - Rango de temperatura en Parámetros (ej. -1 a 5) y tolerancia (ej. 5 min) para ver alertas.
//
// Las horas son del pasado (el viaje termina "ahora"), así el gráfico de Calidad
// se llena de una vez. No usarlo contra producción con un dispositivo real:
// escribe lecturas y km de verdad.
import "dotenv/config";

type Cuerpo = Record<string, unknown>;

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, ...v] = a.slice(2).split("=");
      return [k, v.join("=") || "true"];
    })
);

const URL_BASE = String(args.url ?? "http://localhost:3000").replace(/\/$/, "");
const DISPOSITIVO = args.dispositivo as string | undefined;
const ESCENARIO = String(args.escenario ?? "todos");
const SECRETO = process.env.TELEMETRIA_FRIO_SECRET;

if (!DISPOSITIVO || DISPOSITIVO === "true") {
  console.error("Falta --dispositivo=<ID de dispositivo del sensor>.");
  process.exit(1);
}
if (!SECRETO) {
  console.error("Falta TELEMETRIA_FRIO_SECRET en el entorno (.env).");
  process.exit(1);
}

const MIN = 60 * 1000;

async function enviar(cuerpo: Cuerpo, opciones: { secreto?: string; textoCrudo?: string } = {}) {
  const res = await fetch(`${URL_BASE}/api/telemetria/frio`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${opciones.secreto ?? SECRETO}`,
    },
    body: opciones.textoCrudo ?? JSON.stringify(cuerpo),
  });
  let respuesta: unknown = null;
  try {
    respuesta = await res.json();
  } catch {
    /* sin cuerpo */
  }
  return { status: res.status, respuesta };
}

// Entradas del Zero: bit 7 = ignición, bit 1 = IN1 (equipo de frío).
const ENTRADAS = { apagado: 0, soloIgnicion: 128, equipoYIgnicion: 130 };

/**
 * Viaje de 6 horas, una lectura cada 2 minutos, que termina "ahora":
 *  - min 120: apertura de puerta de 3 min (sube la temperatura pero NO debe alertar con tolerancia 5)
 *  - min 150: equipo de frío apagado 10 min
 *  - min 200: el odómetro del equipo se reinicia (no debe acreditar ni restar km)
 *  - min 240: excursión sostenida de 12 min (SÍ debe alertar y luego resolverse)
 *  - min 300: 20 min de sensor perdido (centinelas, vacíos, INVALID)
 */
function generarViaje(): Cuerpo[] {
  const ahora = Date.now();
  const inicio = ahora - 360 * MIN;
  const cuerpos: Cuerpo[] = [];
  let odometro = 17; // el equipo recién instalado arranca casi en 0
  for (let minuto = 0; minuto <= 360; minuto += 2) {
    const t = inicio + minuto * MIN;
    let temperatura: number | string | null = Math.round((2 + 0.8 * Math.sin(minuto / 25)) * 10) / 10;
    let entradas: number = ENTRADAS.equipoYIgnicion;

    if (minuto >= 120 && minuto < 123) temperatura = 6.8; // puerta abierta
    if (minuto >= 150 && minuto < 160) entradas = ENTRADAS.soloIgnicion; // equipo apagado
    if (minuto >= 240 && minuto < 252) temperatura = 8.4 + (minuto - 240) / 12; // excursión
    if (minuto >= 300 && minuto < 320) {
      const ciclo = [-99, "INVALID", "", null] as const;
      temperatura = ciclo[((minuto - 300) / 2) % ciclo.length];
    }

    odometro += 1700; // ~51 km/h
    if (minuto === 200) odometro = 120; // reinicio del equipo

    cuerpos.push({
      dispositivoId: DISPOSITIVO,
      fechaHora: new Date(t).toISOString(),
      temperatura,
      entradas,
      odometroM: odometro,
      latitud: -32.95 + minuto * 0.0003,
      longitud: -60.65 + minuto * 0.0002,
    });
  }
  return cuerpos;
}

async function correrViaje() {
  console.log("== Viaje de 6 horas ==");
  const cuerpos = generarViaje();
  const conteo: Record<string, number> = {};
  for (const c of cuerpos) {
    const { status, respuesta } = await enviar(c);
    const clave = `${status}${(respuesta as { error?: string })?.error ? " " + (respuesta as { error: string }).error : ""}`;
    conteo[clave] = (conteo[clave] ?? 0) + 1;
  }
  console.table(conteo);
  console.log(`Enviadas ${cuerpos.length} lecturas. Revisá /calidad.`);
}

async function correrCasosMalos() {
  console.log("== Casos malos ==");
  const base = Date.now() - 30 * MIN;
  const iso = (m: number) => new Date(base + m * MIN).toISOString();
  const casos: { nombre: string; esperado: number; ejecutar: () => Promise<{ status: number; respuesta: unknown }> }[] = [
    {
      nombre: "sin autenticación válida",
      esperado: 401,
      ejecutar: () => enviar({ dispositivoId: DISPOSITIVO }, { secreto: "incorrecto" }),
    },
    { nombre: "cuerpo que no es JSON", esperado: 400, ejecutar: () => enviar({}, { textoCrudo: "no soy json" }) },
    { nombre: "sin dispositivoId", esperado: 400, ejecutar: () => enviar({ temperatura: 3 }) },
    {
      nombre: "dispositivo desconocido",
      esperado: 404,
      ejecutar: () => enviar({ dispositivoId: "no-existe-123", temperatura: 3 }),
    },
    {
      nombre: "centinela -99 (no debe alertar)",
      esperado: 200,
      ejecutar: () => enviar({ dispositivoId: DISPOSITIVO, temperatura: -99, fechaHora: iso(1) }),
    },
    {
      nombre: "temperatura como texto",
      esperado: 200,
      ejecutar: () => enviar({ dispositivoId: DISPOSITIVO, temperatura: "3.4", fechaHora: iso(2) }),
    },
    {
      nombre: "muestra del sensor vieja (>5 min)",
      esperado: 200,
      ejecutar: () => enviar({ dispositivoId: DISPOSITIVO, temperatura: 3, edadSensorSeg: 900, fechaHora: iso(3) }),
    },
    {
      nombre: "reintento (misma hora)",
      esperado: 200,
      ejecutar: async () => {
        await enviar({ dispositivoId: DISPOSITIVO, temperatura: 3, fechaHora: iso(4) });
        return enviar({ dispositivoId: DISPOSITIVO, temperatura: 3, fechaHora: iso(4) });
      },
    },
    {
      nombre: "lectura vieja que llega tarde (solo historial)",
      esperado: 200,
      ejecutar: async () => {
        await enviar({ dispositivoId: DISPOSITIVO, temperatura: 3, fechaHora: iso(10) });
        return enviar({ dispositivoId: DISPOSITIVO, temperatura: 3, fechaHora: iso(6) });
      },
    },
    {
      nombre: "hora como segundos desde 1970",
      esperado: 200,
      ejecutar: () => enviar({ dispositivoId: DISPOSITIVO, temperatura: 3, fechaHora: Math.floor((base + 12 * MIN) / 1000) }),
    },
  ];

  const filas = [];
  for (const caso of casos) {
    const { status, respuesta } = await caso.ejecutar();
    filas.push({
      caso: caso.nombre,
      esperado: caso.esperado,
      recibido: status,
      ok: status === caso.esperado ? "OK" : "REVISAR",
      respuesta: JSON.stringify(respuesta).slice(0, 80),
    });
  }
  console.table(filas);
}

async function main() {
  console.log(`Destino: ${URL_BASE}  ·  dispositivo: ${DISPOSITIVO}`);
  if (ESCENARIO === "viaje" || ESCENARIO === "todos") await correrViaje();
  if (ESCENARIO === "casos-malos" || ESCENARIO === "todos") await correrCasosMalos();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
