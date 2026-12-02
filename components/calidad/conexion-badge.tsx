import { Badge } from "@/components/ui/badge";
import { textoMinutos, type EstadoConexion } from "@/lib/telemetria-frio";

/**
 * Semáforo de conexión del sensor. El estado siempre lleva texto (no solo
 * color), y la demora se muestra en minutos para que se pueda leer de un vistazo
 * cuánto hace que el camión no reporta.
 */
export function ConexionBadge({
  estado,
  minutosSinLectura,
}: {
  estado: EstadoConexion;
  minutosSinLectura: number | null;
}) {
  switch (estado) {
    case "EN_LINEA":
      return <Badge variant="success">En línea</Badge>;
    case "DEMORADO":
      return <Badge variant="warning">Demorado · {textoMinutos(minutosSinLectura ?? 0)}</Badge>;
    case "SIN_SENAL":
      return <Badge variant="destructive">Sin señal · {textoMinutos(minutosSinLectura ?? 0)}</Badge>;
    default:
      return <Badge variant="outline">Sin datos</Badge>;
  }
}
