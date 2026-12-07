import { formatearHora } from "@/lib/fecha";
import type { EstadoTramo, EstadoTramoEquipo, Tramo } from "@/lib/estado-frio";

type Estilo = { alto: string; color: string; texto: string };

export const ESTILO_TEMPERATURA: Record<EstadoTramo, Estilo> = {
  OK: { alto: "h-4", color: "bg-success", texto: "En rango" },
  FUERA_BREVE: { alto: "h-5", color: "bg-warning", texto: "Salió un momento" },
  ALERTA: { alto: "h-6", color: "bg-destructive", texto: "Alerta" },
  SIN_DATOS: { alto: "h-4", color: "bg-muted", texto: "Sin datos" },
};

export const ESTILO_EQUIPO: Record<EstadoTramoEquipo, Estilo> = {
  ENCENDIDO: { alto: "h-3", color: "bg-chart-2", texto: "Encendido" },
  APAGADO: { alto: "h-3", color: "bg-muted-foreground/30", texto: "Apagado" },
  SIN_DATOS: { alto: "h-3", color: "bg-muted", texto: "Sin datos" },
};

/**
 * Línea de tiempo en bloques: se lee de un vistazo cuándo hubo algo raro. El
 * estado no depende solo del color: la alerta además es más alta, hay
 * referencia escrita y cada bloque dice su horario al pasar el mouse.
 */
export function FranjaEstado<T extends string>({
  titulo,
  tramos,
  estilos,
}: {
  titulo: string;
  tramos: Tramo<T>[];
  estilos: Record<T, Estilo>;
}) {
  const presentes = (Object.keys(estilos) as T[]).filter((e) => tramos.some((t) => t.estado === e));
  const resumen = presentes
    .map((e) => `${estilos[e].texto}: ${tramos.filter((t) => t.estado === e).length} de ${tramos.length} tramos`)
    .join(", ");

  return (
    <div className="space-y-1">
      <p className="text-xs font-medium">{titulo}</p>
      <div className="flex items-end gap-px" role="img" aria-label={`${titulo}. ${resumen}`}>
        {tramos.map((t) => (
          <span
            key={t.inicio.getTime()}
            title={`${formatearHora(t.inicio)} a ${formatearHora(t.fin)} · ${estilos[t.estado].texto}`}
            className={`min-w-0 flex-1 rounded-[2px] ${estilos[t.estado].alto} ${estilos[t.estado].color}`}
          />
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-muted-foreground">
        <span>hace 24 h</span>
        <span>ahora</span>
      </div>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        {presentes.map((e) => (
          <li key={e} className="flex items-center gap-1">
            <span className={`size-2 rounded-[2px] ${estilos[e].color}`} />
            {estilos[e].texto}
          </li>
        ))}
      </ul>
    </div>
  );
}
