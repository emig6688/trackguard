import Link from "next/link";
import { requireSuperadmin } from "@/lib/permisos";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { capturaActiva } from "@/lib/telemetria-captura";
import { formatearFechaHora } from "@/lib/fecha";

const MAX_FILAS = 50;

export default async function TelemetriaCapturaPage() {
  const { prisma } = await requireSuperadmin();

  const [capturas, total] = await Promise.all([
    prisma.telemetriaCruda.findMany({ orderBy: { recibidoEn: "desc" }, take: MAX_FILAS }),
    prisma.telemetriaCruda.count(),
  ]);
  const activa = capturaActiva();

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link href="/plataforma" className="text-sm text-muted-foreground underline">
          ← Volver a Empresas
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">Telemetría de frío: captura</h1>
          {activa ? <Badge variant="success">Captura activa</Badge> : <Badge variant="secondary">Captura apagada</Badge>}
        </div>
        <p className="text-sm text-muted-foreground">
          Guarda tal cual el cuerpo de cada aviso que llega de Flespi, para ver los nombres reales de
          los parámetros antes de fijar el mapeo. Se borra sola a los 7 días.
        </p>
      </div>

      {!activa && (
        <Card>
          <CardContent className="pt-6 text-sm text-muted-foreground">
            Para activarla, definí la variable <span className="font-mono">TELEMETRIA_FRIO_CAPTURA=1</span>{" "}
            en Vercel (Settings → Environment Variables) y volvé a desplegar. Para apagarla, quitá la
            variable. Solo se capturan los avisos que traen el secreto correcto.
          </CardContent>
        </Card>
      )}

      {capturas.length === 0 ? (
        <p className="text-sm text-muted-foreground">Todavía no se capturó ningún aviso.</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Últimos {capturas.length} de {total} avisos guardados.
          </p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Recibido</TableHead>
                <TableHead>Dispositivo</TableHead>
                <TableHead>Resultado</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {capturas.map((c) => (
                <TableRow key={c.id} className="align-top">
                  <TableCell className="whitespace-nowrap">{formatearFechaHora(c.recibidoEn)}</TableCell>
                  <TableCell className="font-mono text-xs">{c.dispositivoId ?? "—"}</TableCell>
                  <TableCell className="whitespace-normal">
                    <p className="text-xs">{c.resultado}</p>
                    <details className="mt-1">
                      <summary className="cursor-pointer text-xs text-muted-foreground">Ver cuerpo</summary>
                      <pre className="mt-1 max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs">
                        {JSON.stringify(c.payload, null, 2)}
                      </pre>
                    </details>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </div>
  );
}
