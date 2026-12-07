# Piloto sensor de frío (Rinho Zero + L02S)

Basado en las respuestas de Rinho del 7/12/2026. Rango configurado: **−1 a 5 °C** (todos los furgones son refrigerados).

Los comandos se cargan en la terminal del Zero (cable, SMS o servidor), **uno por línea y tal cual están**.
Lo que está entre `<MAYÚSCULAS>` se reemplaza (sin dejar esos signos; los `>` y `<` que abren y cierran cada comando sí van).

## 1. Sensor y prueba de Bluetooth (antes de instalar nada más)

En la app BeaconX Pro (sensor L02S):

- Potencia de transmisión: +6 dBm (máxima).
- Intervalo de emisión: entre 1 y 2 s.
- Cambiar la contraseña de fábrica (figura en la consulta 28 de Rinho).
- Anotar la MAC del sensor.

En el Zero, declarar el sensor (−99 es el valor de "sensor perdido"):

```
>SBS00E,<MAC>,10,120,0,-99<
```

Montaje: sensor dentro de la caja, en la pared que da a la cabina, arriba. Zero en la cabina, del lado del tabique.

Prueba, con la **caja cerrada y el camión en marcha**, repetida varias veces durante un recorrido:

```
>QBS00.age<
```

```
>QBS00.temp<
```

| `age` | Resultado |
|---|---|
| Se mantiene en pocos segundos | Llega bien: seguir con el paso 2 |
| Sube hacia 255 | No llega: hablar con Rinho por el Spider IoT con sonda cableada |

## 2. Cableado del equipo de frío

- Alimentación del Zero con fusible, masa e ignición.
- Relé auxiliar: la bobina toma la señal "equipo en marcha" (o compresor) de la unidad de frío; el contacto normal abierto cierra **IN00 a masa**.
- La señal a tomar la define el técnico de refrigeración según el modelo de la unidad.

## 3. Canal en Flespi

Telematics hub → Channels → **+** → protocolo **Wialon IPS**. Anotar el host y el puerto que asigna Flespi.

## 4. Configuración del Zero

Cargar antes el APN del chip (comando CXAPN o configurador de Rinho).

Servidor:

```
>SCXIPWP5<
>SIP0"ch1492062.flespi.gw",30728<
>SWLNA<
```

Ese host y puerto son los del canal creado en Flespi. Para probar el recorrido sin el equipo:
`node scripts/simular-zero-flespi.mjs ch1492062.flespi.gw 30728`

Contenido del reporte:

```
>SUC00 QWD0| $rep_num:1:| #| $,temp:2:'MBS(0;7)',hum:2:'MBS(0;8)',bat:1:'MBS(0;9)',frio:1:'IN(0)',odo:2:'OT'<
```

Tiempos y reglas (**5 minutos** con ignición apagada, 60 s en marcha, y aviso al encender o apagar el frío):

```
>SIT0000050005<
>STD00E0030000000<
>STD01E0006000000<
>SRL00E;TRG=TD00+;CND=IGN!;ACC={GU010H;@LOG}<
>SRL01E;TRG=TD01+;CND=IGN;ACC={GU011H;@LOG}<
>SRL02E;TRG=IN00+;ACC={GU012H;@LOG}<
>SRL03E;TRG=IN00-;ACC={GU013H;@LOG}<
```

Horómetro del equipo de frío (el sistema todavía no lo usa, pero conviene que el equipo ya cuente):

```
>SRL04E;TRG=IN00+;ACC={SHOE}<
>SRL05E;TRG=IN00-;ACC={SHOD}<
```

Verificar que la plantilla quedó cargada completa:

```
>QUC00<
```

> `>STD00E0030000000<` es el ejemplo de Rinho de 30 min (`0180000000` = 1800 s) pasado a 300 s. **Confirmarlo con Kevin.**

## 5. Envío de Flespi a TruckGuard

Telematics hub → Streams → **+** → tipo **http**:

- URI: `https://truckguard.praxisinteligencia.com/api/telemetria/frio`
- Header: `Authorization: Bearer <TELEMETRIA_FRIO_SECRET>` (el mismo valor que está en Vercel)
- `limit_messages`: 50

En la ficha del stream, pestaña **Channels** → **+** → elegir el canal del paso 3. No agregar además el dispositivo: los mensajes llegarían duplicados.

## 6. TruckGuard

1. En Vercel: `TELEMETRIA_FRIO_CAPTURA` = `1` y volver a deployar.
2. En la ficha del camión: cargar el sensor con ID = el `ident` que muestra Flespi (o Plataforma → Telemetría de frío). La entrada del equipo de frío se deja vacía.
3. Controlar en Plataforma → Telemetría de frío que lleguen `ident`, `temp`, `frio`, `odo`, `timestamp`, `position.latitude`.
4. Controlar en Calidad: temperatura, estado del equipo, y encender/apagar el frío para ver el cambio.
5. Al terminar el piloto, quitar `TELEMETRIA_FRIO_CAPTURA`.

## 7. Verificación del sensor

El L02S no trae certificado de calibración. Compararlo con un termómetro patrón calibrado a la temperatura de trabajo y dejarlo registrado.

## Consultas pendientes a Kevin (Rinho)

1. ¿`>STD00E0030000000<` es correcto para reportar cada 5 minutos?
2. Con la ignición apagada y el modo de bajo consumo, ¿sigue enviando ese reporte cada 5 minutos con el equipo de frío andando?
3. ¿Cuál es la sintaxis exacta de CXAPN para el chip que usemos?
4. Datos para sumar el servidor de gestión (DM) de Rinho como respaldo.
