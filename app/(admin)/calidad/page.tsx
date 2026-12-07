import Link from "next/link";
import {
  CircleCheck,
  CircleDashed,
  CircleOff,
  History,
  OctagonAlert,
  TriangleAlert,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { requireEmpresa, ROLES_CALIDAD } from "@/lib/permisos";
import { Card, CardContent } from "@/components/ui/card";
import { AutoActualizar } from "@/components/calidad/auto-actualizar";
import { ConexionBadge } from "@/components/calidad/conexion-badge";
import { ESTILO_EQUIPO, ESTILO_TEMPERATURA, FranjaEstado } from "@/components/calidad/franja-estado";
import { TemperaturaChart } from "@/components/calidad/temperatura-chart";
import { obtenerPanelCalidad, type PanelCalidad, type TarjetaCalidad } from "@/lib/calidad";
import { estaFueraDeRango, type NivelFrio, type Rango } from "@/lib/estado-frio";
import { formatearFechaHora } from "@/lib/fecha";
import { textoDuracion } from "@/lib/telemetria-frio";
import { ETIQUETA_INCIDENTE } from "@/components/calidad/etiquetas";

const ROJO = "bg-destructive/10 text-destructive border-destructive/40";
const AMARILLO = "bg-warning/15 text-warning-foreground border-warning/50 dark:text-warning";
const VERDE = "bg-success/10 text-success border-success/40";
const GRIS = "bg-muted text-muted-foreground border-border";

// Cada estado lleva ícono y texto además del color.
const ESTILO_NIVEL: Record<NivelFrio, { icono: LucideIcon; clase: string }> = {
  PROBLEMA: { icono: OctagonAlert, clase: ROJO },
  SIN_SENAL: { icono: WifiOff, clase: ROJO },
  ATENCION: { icono: TriangleAlert, clase: AMARILLO },
  HUBO: { icono: History, clase: AMARILLO },
  SIN_DATOS: { icono: CircleDashed, clase: GRIS },
  OK: { icono: CircleCheck, clase: VERDE },
  INACTIVO: { icono: CircleOff, clase: GRIS },
};

const GRUPOS: { titulo: string; niveles: NivelFrio[]; icono: LucideIcon; clase: string }[] = [
  { titulo: "Con problema ahora", niveles: ["PROBLEMA"], icono: OctagonAlert, clase: ROJO },
  { titulo: "Para revisar", niveles: ["SIN_SENAL", "ATENCION", "SIN_DATOS"], icono: TriangleAlert, clase: AMARILLO },
  { titulo: "Hubo inconvenientes (24 h)", niveles: ["HUBO"], icono: History, clase: AMARILLO },
  { titulo: "En orden", niveles: ["OK"], icono: CircleCheck, clase: VERDE },
];

const grados = (v: number | null) => (v == null ? "—" : `${v.toLocaleString("es-AR")}°`);

function Resumen({ tarjetas }: { tarjetas: TarjetaCalidad[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {GRUPOS.map((g) => {
        const cantidad = tarjetas.filter((t) => g.niveles.includes(t.estado.nivel)).length;
        const Icono = g.icono;
        return (
          <div key={g.titulo} className={`rounded-xl border p-3 ${cantidad > 0 ? g.clase : GRIS}`}>
            <p className="flex items-center gap-1.5 text-xs font-medium">
              <Icono className="size-4 shrink-0" aria-hidden />
              {g.titulo}
            </p>
            <p className="mt-1 text-3xl font-semibold tabular-nums">{cantidad}</p>
          </div>
        );
      })}
    </div>
  );
}

function Tarjeta({ t, rango, panel }: { t: TarjetaCalidad; rango: Rango; panel: PanelCalidad }) {
  const { icono: Icono, clase } = ESTILO_NIVEL[t.estado.nivel];
  const lectura = t.ultimaLectura;
  const temperatura = lectura?.temperatura ?? null;
  const fuera = temperatura != null && estaFueraDeRango(temperatura, rango);
  // Sin señal, el último valor ya no es "la temperatura actual".
  const datoViejo = t.conexion.estado === "SIN_SENAL" || !t.sensorActivo;

  return (
    <Card className="gap-0 overflow-hidden pt-0">
      <div className={`flex items-start gap-3 border-b px-4 py-3 ${clase}`}>
        <Icono className="mt-0.5 size-6 shrink-0" aria-hidden />
        <div className="min-w-0">
          <p className="leading-tight font-semibold">{t.estado.titulo}</p>
          <p className="text-xs">{t.estado.detalle}</p>
        </div>
      </div>

      <CardContent className="space-y-4 pt-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Link
              href={`/calidad/${t.vehiculo.id}`}
              className="text-lg font-semibold underline-offset-4 hover:underline"
            >
              {t.vehiculo.patente}
            </Link>
            <p
              className={`text-5xl font-semibold tabular-nums ${
                datoViejo ? "text-muted-foreground" : fuera ? "text-destructive" : ""
              }`}
            >
              {temperatura == null ? "—" : `${temperatura.toLocaleString("es-AR")}°C`}
            </p>
            <p className="text-xs text-muted-foreground">
              {datoViejo ? "Última temperatura conocida" : "Temperatura actual"}
              {(rango.minimo != null || rango.maximo != null) &&
                ` · rango ${grados(rango.minimo)} a ${grados(rango.maximo)}`}
            </p>
          </div>
          <div className="space-y-1 text-xs text-muted-foreground sm:text-right">
            <p>
              Equipo de frío:{" "}
              <span className="text-sm font-semibold text-foreground">
                {lectura?.equipoEncendido == null ? "Sin dato" : lectura.equipoEncendido ? "Encendido" : "Apagado"}
              </span>
            </p>
            <p>
              Mín. / máx. 24 h:{" "}
              <span className="font-medium text-foreground tabular-nums">
                {grados(t.minima24h)} / {grados(t.maxima24h)}
              </span>
            </p>
            <p>{lectura ? `Última lectura: ${formatearFechaHora(lectura.fechaHora)}` : "Sin lecturas"}</p>
            {t.sensorActivo && lectura && (
              <ConexionBadge estado={t.conexion.estado} minutosSinLectura={t.conexion.minutosSinLectura} />
            )}
          </div>
        </div>

        {t.puntos.length > 0 ? (
          <TemperaturaChart
            puntos={t.puntos}
            minimo={rango.minimo}
            maximo={rango.maximo}
            periodo="24h"
            desde={panel.desde.getTime()}
            hasta={panel.hasta.getTime()}
            alto={170}
          />
        ) : (
          <p className="rounded-lg bg-muted px-3 py-6 text-center text-sm text-muted-foreground">
            Sin lecturas de temperatura en las últimas 24 horas.
          </p>
        )}

        <FranjaEstado titulo="Temperatura" tramos={t.franjaTemperatura} estilos={ESTILO_TEMPERATURA} />
        <FranjaEstado titulo="Equipo de frío" tramos={t.franjaEquipo} estilos={ESTILO_EQUIPO} />

        <div className="space-y-1 border-t pt-3">
          <p className="text-xs font-medium">Incidentes de los últimos 7 días</p>
          {t.incidentes.length === 0 ? (
            <p className="text-xs text-muted-foreground">Ninguno.</p>
          ) : (
            <ul className="space-y-1">
              {t.incidentes.map((i) => (
                <li key={i.id} className="flex items-start gap-1.5 text-xs">
                  <span
                    className={`mt-1 size-2 shrink-0 rounded-full ${
                      i.resueltaEn ? "bg-muted-foreground" : "bg-destructive"
                    }`}
                    aria-hidden
                  />
                  <span>
                    <span className="font-medium">{i.resueltaEn ? "Resuelto" : "EN CURSO"}</span> ·{" "}
                    {ETIQUETA_INCIDENTE[i.tipo]} · {formatearFechaHora(i.abiertaEn)} · duró {textoDuracion(i.abiertaEn, i.resueltaEn ?? panel.hasta)}
                    {i.temperaturaMinima != null &&
                      i.temperaturaMaxima != null &&
                      ` · entre ${grados(i.temperaturaMinima)} y ${grados(i.temperaturaMaxima)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {t.incidentesSemana > t.incidentes.length && (
            <p className="text-xs text-muted-foreground">y {t.incidentesSemana - t.incidentes.length} más.</p>
          )}
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          <Link href={`/calidad/${t.vehiculo.id}`} className="font-medium underline">
            Ver 7 días e historial
          </Link>
          <Link href={`/vehiculos/${t.vehiculo.id}`} className="underline">
            Ficha del vehículo
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}

export default async function CalidadPage() {
  const { user, prisma } = await requireEmpresa(ROLES_CALIDAD);
  const panel = await obtenerPanelCalidad(prisma, user.empresaId!);
  const { rango, tarjetas } = panel;

  return (
    <div className="space-y-6">
      <AutoActualizar />
      <div>
        <h1 className="text-2xl font-semibold">Calidad</h1>
        <p className="text-sm text-muted-foreground">
          Estado del frío de los vehículos con sensor.
          {(rango.minimo != null || rango.maximo != null) &&
            ` Rango permitido: ${grados(rango.minimo)} a ${grados(rango.maximo)}.`}{" "}
          Se actualiza solo cada minuto · {formatearFechaHora(panel.hasta)}
        </p>
      </div>

      {panel.control.atrasado && tarjetas.some((t) => t.sensorActivo) && (
        <div className={`flex items-start gap-2 rounded-xl border p-3 text-sm ${AMARILLO}`}>
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            El control automático de sensores no está corriendo
            {panel.control.ultimaRevision
              ? ` (última revisión: ${formatearFechaHora(panel.control.ultimaRevision)})`
              : ""}
            . Los avisos de &quot;sin señal&quot; no se van a enviar.
          </p>
        </div>
      )}

      {tarjetas.length === 0 ? (
        <Card>
          <CardContent className="space-y-2 pt-6 text-sm text-muted-foreground">
            <p>Todavía no hay ningún vehículo con sensor de frío activado.</p>
            <p>
              Se activa desde la ficha de cada vehículo en{" "}
              <Link href="/vehiculos" className="underline">
                Mantenedor → Vehículos
              </Link>
              , una vez que el sensor Rinho esté instalado y dado de alta en Flespi.
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          <Resumen tarjetas={tarjetas} />
          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
            {tarjetas.map((t) => (
              <Tarjeta key={t.vehiculo.id} t={t} rango={rango} panel={panel} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
