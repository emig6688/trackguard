import Link from "next/link";
import { ChevronRight, TriangleAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AMARILLO, ESTILO_NIVEL, GRIS, GRUPOS } from "@/components/calidad/estilos-nivel";
import type { ResumenFrio } from "@/lib/calidad";
import { formatearFechaHora } from "@/lib/fecha";

const MAXIMO_EN_LISTA = 6;

export function ResumenFrioCard({ resumen }: { resumen: ResumenFrio }) {
  const { camiones, control } = resumen;
  // Los que están en orden solo se cuentan; la lista es de los que hay que mirar.
  const aRevisar = camiones.filter((c) => c.estado.nivel !== "OK");
  const visibles = aRevisar.slice(0, MAXIMO_EN_LISTA);

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>Frío de los camiones</CardTitle>
        <Link href="/calidad" className="text-sm underline">
          Ver Calidad
        </Link>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {GRUPOS.map((g) => {
            const cantidad = camiones.filter((c) => g.niveles.includes(c.estado.nivel)).length;
            const Icono = g.icono;
            return (
              <span
                key={g.titulo}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${cantidad > 0 ? g.clase : GRIS}`}
              >
                <Icono className="size-3.5 shrink-0" aria-hidden />
                <span className="text-sm font-semibold tabular-nums">{cantidad}</span>
                {g.titulo}
              </span>
            );
          })}
        </div>

        {control.atrasado && (
          <div className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${AMARILLO}`}>
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>
              El control automático de sensores no está corriendo
              {control.ultimaRevision
                ? ` (última revisión: ${formatearFechaHora(control.ultimaRevision)})`
                : ""}
              . Los avisos de &quot;sin señal&quot; no se van a enviar.
            </p>
          </div>
        )}

        {visibles.length > 0 && (
          <ul className="space-y-2">
            {visibles.map((c) => {
              const { icono: Icono, clase } = ESTILO_NIVEL[c.estado.nivel];
              return (
                <li key={c.vehiculo.id}>
                  <Link
                    href={`/calidad/${c.vehiculo.id}`}
                    className={`flex items-center gap-3 rounded-lg border px-3 py-2 hover:brightness-95 ${clase}`}
                  >
                    <Icono className="size-5 shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold">
                        {c.vehiculo.patente} · {c.estado.titulo}
                      </span>
                      <span className="block text-xs">{c.estado.detalle}</span>
                    </span>
                    {c.temperatura != null && (
                      <span className="text-right">
                        <span className="block text-lg font-semibold tabular-nums">
                          {c.temperatura.toLocaleString("es-AR")}°C
                        </span>
                        {!c.temperaturaVigente && <span className="block text-xs">última conocida</span>}
                      </span>
                    )}
                    <ChevronRight className="size-4 shrink-0" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}

        {aRevisar.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Todos los camiones con sensor están en rango y reportando.
          </p>
        )}
        {aRevisar.length > visibles.length && (
          <p className="text-sm text-muted-foreground">y {aRevisar.length - visibles.length} más...</p>
        )}
      </CardContent>
    </Card>
  );
}
