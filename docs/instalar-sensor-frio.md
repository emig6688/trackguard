# Pasos para poner en marcha cada sensor de frío

Repetir por cada camión. Los comandos del equipo están en [piloto-frio-rinho.md](piloto-frio-rinho.md).

**Antes del primer camión:** hacer la prueba de Bluetooth (paso 1 del piloto) y mandar las consultas a Kevin (Rinho).

## 1. En el camión (instalador)

- [ ] Sensor de temperatura dentro de la caja, en la pared que da a la cabina, arriba.
- [ ] Equipo (Zero) en la cabina, con fusible, masa e ignición.
- [ ] Relé del equipo de frío conectado a la entrada IN00.
- [ ] Equipo configurado: APN del chip, destino `ch1492062.flespi.gw` puerto `30728`, plantilla del reporte, tiempos y la MAC de su sensor.

## 2. Mirar el identificador en Flespi

- [ ] Flespi → Channels → el canal → **Logs & Messages**.
- [ ] Anotar el valor de `ident`.
- [ ] Comprobar que lleguen `custom.temp`, `custom.frio` y `custom.odo`.

No agregar el equipo como "device" en Flespi: los datos llegarían duplicados.

| Camión (patente) | `ident` | Fecha de instalación |
|---|---|---|
| | | |
| | | |

## 3. Cargarlo en TruckGuard

- [ ] Mantenedor → Vehículos → abrir el camión → cargar el sensor con el `ident` exacto.
- [ ] Dejar vacía la entrada del equipo de frío.

## 4. Comprobar en la pantalla Calidad

- [ ] Aparece el camión y dice "En línea" (puede tardar unos minutos).
- [ ] La temperatura coincide con un termómetro de referencia. Anotar la diferencia.
- [ ] Encender y apagar el equipo de frío: tiene que cambiar "Encendido / Apagado".
- [ ] Después de un viaje, los km del vehículo aumentaron.

## 5. Probar los avisos (al menos con el primer camión)

- [ ] **Temperatura:** dejar el sensor fuera del frío más de los minutos de tolerancia. Llega "Temperatura fuera de rango". Al volver, "Temperatura normalizada".
- [ ] **Sin señal:** desconectar el equipo. A la hora y unos minutos llega "Sensor de frío sin señal". Al reconectar, "Sensor de frío reconectado".
- [ ] Confirmar que el aviso les llegó a administrador, encargado de mantenimiento y encargado de logística (email y app).

Cada persona tiene que activar las notificaciones en su celular.

## 6. Al terminar

- [ ] Revisar Parámetros → Calidad y frío (rango -1 a 5 °C, tiempos y destinatarios).
- [ ] Si quedó cargada en Vercel la variable `TELEMETRIA_FRIO_CAPTURA`, borrarla.
- [ ] Descargar un informe PDF del camión para confirmar que sale con datos.

## Si algo no funciona

| Qué pasa | Revisar |
|---|---|
| No aparece nada en Flespi | Chip, APN, destino y alimentación del equipo |
| Aparece en Flespi pero no en Calidad | `ident` mal copiado, sensor sin cargar, o el envío (stream) detenido en Flespi |
| "Sin lectura de temperatura" | MAC del sensor, batería del sensor o alcance del Bluetooth |
| El equipo de frío figura siempre apagado | Relé e IN00 |
| No llega el aviso "sin señal" | Que Calidad no muestre el cartel del control automático (ver [control-sensores-frio.md](control-sensores-frio.md)) |
