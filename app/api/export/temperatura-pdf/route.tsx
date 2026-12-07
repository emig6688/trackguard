import { NextResponse } from "next/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { requireEmpresa, ROLES_CALIDAD } from "@/lib/permisos";
import { obtenerDatosReporteTemperatura, periodoDelReporte } from "@/lib/reporte-temperatura";
import { ReporteTemperaturaDocument } from "@/lib/pdf/reporte-temperatura";

export const maxDuration = 60;

export async function GET(request: Request) {
  const { user, prisma } = await requireEmpresa(ROLES_CALIDAD);
  const { searchParams } = new URL(request.url);

  const periodo = periodoDelReporte(searchParams.get("desde"), searchParams.get("hasta"));
  if ("error" in periodo) {
    return new NextResponse(periodo.error, { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }

  const datos = await obtenerDatosReporteTemperatura(
    prisma,
    user.empresaId!,
    searchParams.get("vehiculoId") ?? "",
    periodo.desde,
    periodo.hasta
  );
  if (!datos) return new NextResponse("Vehículo no encontrado.", { status: 404 });

  const buffer = await renderToBuffer(<ReporteTemperaturaDocument datos={datos} generadoEn={new Date()} />);
  const archivo = `temperatura-${datos.patente.replace(/[^A-Za-z0-9-]/g, "")}-${searchParams.get("desde")}.pdf`;

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${archivo}"`,
    },
  });
}
