import Link from "next/link";
import { notFound } from "next/navigation";
import { requireEmpresa, ROLES_CALIDAD } from "@/lib/permisos";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConexionBadge } from "@/components/calidad/conexion-badge";
import { TemperaturaChart } from "@/components/calidad/temperatura-chart";
import { ETIQUETA_INCIDENTE } from "@/components/calidad/etiquetas";
import { formatearFechaHora } from "@/lib/fecha";
import { obtenerDetalleCalidad, periodoDeParametro } from "@/lib/calidad";
import { textoDuracion, textoMinutos } from "@/lib/telemetria-frio";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const PERIODOS = [
  { valor: "24h", label: "Últimas 24 horas" },
  { valor: "7d", label: "Últimos 7 días" },
] as const;

function formatearTemperatura(valor: number | null) {
  return valor == null ? "sin dato" : `${valor.toLocaleString("es-AR")}°C`;
}

export default async function CalidadVehiculoPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ periodo?: string }>;
}) {
  const { id } = await params;
  const { periodo: periodoParam } = await searchParams;
  const { user, prisma } = await requireEmpresa(ROLES_CALIDAD);

  const periodo = periodoDeParametro(periodoParam);
  const detalle = await obtenerDetalleCalidad(prisma, user.empresaId!, id, periodo);
  if (!detalle) notFound();

  const { rango, ultimaLectura, conexion, puntos } = detalle;
  const temperaturaFuera =
    ultimaLectura?.temperatura != null &&
    ((rango.minimo != null && ultimaLectura.temperatura < rango.minimo) ||
      (rango.maximo != null && ultimaLectura.temperatura > rango.maximo));
  const hayRango = rango.minimo != null || rango.maximo != null;
  const alertasAbiertas = detalle.excursiones.filter((e) => e.resueltaEn == null);
  // Fecha argentina (AAAA-MM-DD) para los campos del informe: última semana.
  const diaArgentino = (fecha: Date) =>
    fecha.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  const hoy = diaArgentino(detalle.hasta);
  const haceUnaSemana = diaArgentino(new Date(detalle.hasta.getTime() - 6 * 24 * 3600 * 1000));
  const filasTabla = [...puntos].filter((p) => p.promedio != null).reverse().slice(0, 48);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link href="/calidad" className="text-sm text-muted-foreground underline">
          ← Volver a Calidad
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{detalle.vehiculo.patente}</h1>
          {detalle.sensor.activo ? (
            <ConexionBadge estado={conexion.estado} minutosSinLectura={conexion.minutosSinLectura} />
          ) : (
            <Badge variant="secondary">Sensor desactivado</Badge>
          )}
          {alertasAbiertas.length > 0 && (
            <Badge variant="destructive">{alertasAbiertas.length} alerta(s) abierta(s)</Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          Temperatura y estado del equipo de frío. Dispositivo{" "}
          <span className="font-mono text-xs">{detalle.sensor.dispositivoId}</span>.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card size="sm">
          <CardContent className="space-y-1">
            <p className="text-xs text-muted-foreground">Temperatura actual</p>
            <p className={`text-2xl font-semibold tabular-nums ${temperaturaFuera ? "text-destructive" : ""}`}>
              {formatearTemperatura(ultimaLectura?.temperatura ?? null)}
            </p>
            {temperaturaFuera && <p className="text-xs text-destructive">Fuera del rango permitido</p>}
          </CardContent>
        </Card>
        <Card size="sm">
          <CardContent className="space-y-1">
            <p className="text-xs text-muted-foreground">Equipo de frío</p>
            <p className="text-2xl font-semibold">
              {ultimaLectura?.equipoEncendido == null
                ? "Sin dato"
                : ultimaLectura.equipoEncendido
                  ? "Encendido"
                  : "Apagado"}
            </p>
          </CardContent>
        </Card>
        <Card size="sm">
          <CardContent className="space-y-1">
            <p className="text-xs text-muted-foreground">Rango permitido</p>
            <p className="text-2xl font-semibold tabular-nums">
              {hayRango
                ? `${rango.minimo ?? "—"}° a ${rango.maximo ?? "—"}°`
                : "Sin definir"}
            </p>
            {!hayRango && (
              <p className="text-xs text-muted-foreground">
                Se configura en{" "}
                <Link href="/notificaciones" className="underline">
                  Parámetros
                </Link>
                .
              </p>
            )}
          </CardContent>
        </Card>
        <Card size="sm">
          <CardContent className="space-y-1">
            <p className="text-xs text-muted-foreground">Última lectura</p>
            <p className="text-base font-semibold">
              {ultimaLectura ? formatearFechaHora(ultimaLectura.fechaHora) : "Todavía ninguna"}
            </p>
            {conexion.minutosSinLectura != null && (
              <p className="text-xs text-muted-foreground">hace {textoMinutos(conexion.minutosSinLectura)}</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Informe de temperatura (PDF)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <form action="/api/export/temperatura-pdf" method="get" className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="vehiculoId" value={detalle.vehiculo.id} />
            <div className="space-y-1.5">
              <Label htmlFor="desde">Desde</Label>
              <Input id="desde" name="desde" type="date" defaultValue={haceUnaSemana} max={hoy} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hasta">Hasta</Label>
              <Input id="hasta" name="hasta" type="date" defaultValue={hoy} max={hoy} required />
            </div>
            <Button type="submit" size="sm">
              Descargar PDF
            </Button>
          </form>
          <p className="text-xs text-muted-foreground">
            Resumen, gráfico, incidentes y registro hora por hora. Hasta 31 días.
          </p>
        </CardContent>
      </Card>

      {detalle.ultimaPosicion && (
        <p className="text-sm text-muted-foreground">
          Última posición conocida ({formatearFechaHora(detalle.ultimaPosicion.fechaHora)}):{" "}
          <span className="tabular-nums">
            {detalle.ultimaPosicion.latitud.toFixed(5)}, {detalle.ultimaPosicion.longitud.toFixed(5)}
          </span>{" "}
          ·{" "}
          <a
            className="underline"
            target="_blank"
            rel="noopener noreferrer"
            href={`https://www.google.com/maps?q=${detalle.ultimaPosicion.latitud},${detalle.ultimaPosicion.longitud}`}
          >
            Ver en el mapa
          </a>
        </p>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Temperatura del furgón</CardTitle>
            <div className="flex flex-wrap gap-2">
              {PERIODOS.map((p) => (
                <Link key={p.valor} href={`/calidad/${detalle.vehiculo.id}?periodo=${p.valor}`}>
                  <Badge variant={periodo === p.valor ? "default" : "outline"}>{p.label}</Badge>
                </Link>
              ))}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {puntos.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No hay lecturas de temperatura en este período.
            </p>
          ) : (
            <>
              <TemperaturaChart
                puntos={puntos}
                minimo={rango.minimo}
                maximo={rango.maximo}
                periodo={detalle.periodo}
                desde={detalle.desde.getTime()}
                hasta={detalle.hasta.getTime()}
              />
              <p className="text-xs text-muted-foreground">
                {hayRango && "La franja verde es el rango permitido; los puntos rojos están fuera de él. "}
                Los cortes de la línea son tramos sin lecturas (sensor o equipo sin señal).
                {detalle.lecturasSinTemperatura > 0 &&
                  ` En este período ${detalle.lecturasSinTemperatura} de ${detalle.lecturasEnPeriodo} reportes llegaron sin temperatura válida.`}
              </p>
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground">Ver los datos en una tabla</summary>
                <div className="mt-2 max-h-72 overflow-y-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Hora</TableHead>
                        <TableHead>Promedio</TableHead>
                        <TableHead>Mínima</TableHead>
                        <TableHead>Máxima</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filasTabla.map((p) => (
                        <TableRow key={p.t}>
                          <TableCell>{formatearFechaHora(new Date(p.t))}</TableCell>
                          <TableCell className="tabular-nums">{formatearTemperatura(p.promedio)}</TableCell>
                          <TableCell className="tabular-nums">{formatearTemperatura(p.minimo)}</TableCell>
                          <TableCell className="tabular-nums">{formatearTemperatura(p.maximo)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">Se muestran los 48 tramos más recientes.</p>
              </details>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Historial de excursiones fuera de rango</CardTitle>
        </CardHeader>
        <CardContent>
          {detalle.excursiones.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Este vehículo no tiene alertas de temperatura registradas.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Estado</TableHead>
                  <TableHead>Fuera de rango desde</TableHead>
                  <TableHead>Resuelta</TableHead>
                  <TableHead>Duración</TableHead>
                  <TableHead>Mínima / máxima</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {detalle.excursiones.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      {e.resueltaEn ? (
                        <Badge variant="success">Resuelta</Badge>
                      ) : (
                        <Badge variant="destructive">En curso</Badge>
                      )}
                    </TableCell>
                    <TableCell>{formatearFechaHora(e.abiertaEn)}</TableCell>
                    <TableCell>{e.resueltaEn ? formatearFechaHora(e.resueltaEn) : "—"}</TableCell>
                    <TableCell className="tabular-nums">
                      {e.resueltaEn ? textoDuracion(e.abiertaEn, e.resueltaEn) : "—"}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {e.temperaturaMinima != null && e.temperaturaMaxima != null
                        ? `${e.temperaturaMinima.toLocaleString("es-AR")}° / ${e.temperaturaMaxima.toLocaleString("es-AR")}°`
                        : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            La alerta se abre cuando la temperatura lleva el tiempo configurado en Parámetros fuera
            de rango; la hora y la duración cuentan desde que la temperatura salió del rango.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Historial de fallas del sensor</CardTitle>
        </CardHeader>
        <CardContent>
          {detalle.fallasSensor.length === 0 ? (
            <p className="text-sm text-muted-foreground">Este sensor no tiene fallas registradas.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Estado</TableHead>
                  <TableHead>Falla</TableHead>
                  <TableHead>Desde</TableHead>
                  <TableHead>Resuelta</TableHead>
                  <TableHead>Duración</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {detalle.fallasSensor.map((f) => (
                  <TableRow key={f.id}>
                    <TableCell>
                      {f.resueltaEn ? (
                        <Badge variant="success">Resuelta</Badge>
                      ) : (
                        <Badge variant="destructive">En curso</Badge>
                      )}
                    </TableCell>
                    <TableCell>{ETIQUETA_INCIDENTE[f.tipo]}</TableCell>
                    <TableCell>{formatearFechaHora(f.abiertaEn)}</TableCell>
                    <TableCell>{f.resueltaEn ? formatearFechaHora(f.resueltaEn) : "—"}</TableCell>
                    <TableCell className="tabular-nums">
                      {f.resueltaEn ? textoDuracion(f.abiertaEn, f.resueltaEn) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
