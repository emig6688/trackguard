// Simula un Rinho Zero hablando Wialon IPS contra un canal de Flespi, para
// probar el recorrido Flespi -> stream -> TruckGuard sin tener el equipo.
// Usa la misma plantilla de parámetros que confirmó Rinho (consulta 8).
//
// Uso: node scripts/simular-zero-flespi.mjs <host> <puerto> [ident] [--sin-odometro]
//
// --sin-odometro: al probar con un camión real cargado en TruckGuard, evita
// que la prueba fije una base de odómetro que después altere sus km.
//
// Con el ident por defecto ("prueba-zero") TruckGuard descarta la lectura por
// dispositivo desconocido: no se carga ningún dato, pero queda visible en
// Plataforma → Telemetría de frío si la captura está activa.
import net from "node:net";

const sinOdometro = process.argv.includes("--sin-odometro");
const [host, puerto, ident = "prueba-zero"] = process.argv.slice(2).filter((a) => a !== "--sin-odometro");
if (!host || !puerto) {
  console.error("Uso: node scripts/simular-zero-flespi.mjs <host> <puerto> [ident]");
  process.exit(1);
}

const dos = (n) => String(n).padStart(2, "0");
const ahora = new Date();
const fecha = dos(ahora.getUTCDate()) + dos(ahora.getUTCMonth() + 1) + dos(ahora.getUTCFullYear() % 100);
const hora = dos(ahora.getUTCHours()) + dos(ahora.getUTCMinutes()) + dos(ahora.getUTCSeconds());

const parametros =
  "rep_num:1:12,temp:2:3.4,hum:2:81.0,bat:1:3010,frio:1:1" + (sinOdometro ? "" : ",odo:2:42482");
const datos = `#D#${fecha};${hora};3122.1080;S;06418.6938;W;0;0;520;9;1.1;1;0;13.80,4.10;NA;${parametros}`;
const mensajes = [`#L#${ident};NA`, datos];
const esperado = ["#AL#1", "#AD#1"];

let paso = 0;
const socket = net.connect(Number(puerto), host);
socket.setTimeout(15_000);

function enviar() {
  console.log("-> " + mensajes[paso]);
  socket.write(mensajes[paso] + "\r\n");
}

function terminar(codigo, texto) {
  console.log(texto);
  process.exitCode = codigo;
  socket.destroy();
}

socket.on("connect", enviar);
socket.on("data", (buffer) => {
  const respuesta = buffer.toString().trim();
  console.log("<- " + respuesta);
  if (respuesta !== esperado[paso]) return terminar(1, "Flespi no aceptó el mensaje.");
  paso += 1;
  if (paso < mensajes.length) return enviar();
  terminar(0, `Listo: Flespi recibió la lectura de "${ident}".`);
});
socket.on("timeout", () => terminar(1, "Sin respuesta en 15 segundos: revisar host y puerto."));
socket.on("error", (error) => terminar(1, "No se pudo conectar: " + error.message));
