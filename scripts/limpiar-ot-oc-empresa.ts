// Limpia de UNA empresa las órdenes de trabajo que NO son de mantenimiento
// preventivo y TODAS las órdenes de compra, sin tocar nada más.
//
// Se conserva:
//   - Las OT con origen PREVENTIVO (en cualquier estado, también las de la
//     papelera) junto con sus ítems, repuestos, historial y facturas.
//   - Todo lo demás de la base: usuarios, choferes, vehículos, planes de
//     mantenimiento, pañol (incluido su stock), documentos, checklists,
//     eventos de ruta, combustible, gastos, notificaciones, etc.
//
// Se borra (con sus hijos por cascada):
//   - OT con origen CHECKLIST, EVENTO_RUTA o MANUAL (activas y en papelera):
//     historial, repuestos, facturas, derivación externa y ítems.
//   - Todas las OC (activas y en papelera): ítems y presupuestos.
//
// También se borran las filas de Archivo (fotos, facturas, presupuestos) que
// colgaban de lo que se borra: foto de ítem de OC, factura de OC, presupuestos
// de OC, facturas / foto de reparación / adjunto de presupuesto de derivación
// / adjuntos de las OT no preventivas. Un Archivo que además lo use algo que
// se conserva (OT preventiva, documento, checklist, ruta, combustible, gasto)
// NO se borra. Los archivos físicos en Vercel Blob no se tocan, solo la fila.
//
// El stock del pañol no se toca ni se recalcula (se verifica que quede igual).
//
// Por diseño, sin --confirmo SOLO muestra el conteo (dry-run).
// Uso:
//   npx tsx scripts/limpiar-ot-oc-empresa.ts "LA SUPERIOR"             (dry-run)
//   npx tsx scripts/limpiar-ot-oc-empresa.ts "LA SUPERIOR" --confirmo  (borra de verdad)
//
// Corre contra la base de DATABASE_URL en ese momento: revisar el destino que
// imprime antes de agregar --confirmo.
import "dotenv/config";
import { PrismaClient } from "../app/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

type Tx = Pick<
  PrismaClient,
  | "ordenDeTrabajo"
  | "ordenCompra"
  | "usuario"
  | "vehiculo"
  | "planMantenimiento"
  | "articuloPanol"
  | "documento"
  | "eventoRuta"
  | "checklistRealizado"
  | "cargaCombustible"
  | "gasto"
  | "notificacion"
  | "archivo"
>;

const NO_PREVENTIVA = { origen: { not: "PREVENTIVO" as const } };
const PREVENTIVA = { origen: "PREVENTIVO" as const };

// Archivos de la empresa que cuelgan de algo que se borra (toda OC, o una OT
// no preventiva). Se calcula ANTES de borrar.
function whereArchivosDeLoQueSeBorra(empresaId: string) {
  return {
    empresaId,
    OR: [
      { ordenesCompraFactura: { some: {} } },
      { ordenCompraItemsFoto: { some: {} } },
      { presupuestosCompra: { some: {} } },
      { ordenesDeTrabajo: { some: NO_PREVENTIVA } },
      { ordenesTrabajoFoto: { some: NO_PREVENTIVA } },
      { facturas: { some: { ordenDeTrabajo: NO_PREVENTIVA } } },
      { derivacionesExternas: { some: { ordenDeTrabajo: NO_PREVENTIVA } } },
      { itemsPreventivoFoto: { some: { ordenDeTrabajo: NO_PREVENTIVA } } },
    ],
  };
}

// De esos, los que NO usa nada que se conserva (se evalúa antes de borrar, por
// eso ignora a propósito las referencias de OC y de OT no preventivas).
const SIN_USO_QUE_SE_CONSERVA = {
  documentos: { none: {} },
  checklistRespuestas: { none: {} },
  eventosRuta: { none: {} },
  cargasCombustible: { none: {} },
  gastos: { none: {} },
  ordenesDeTrabajo: { none: PREVENTIVA },
  ordenesTrabajoFoto: { none: PREVENTIVA },
  facturas: { none: { ordenDeTrabajo: PREVENTIVA } },
  derivacionesExternas: { none: { ordenDeTrabajo: PREVENTIVA } },
  itemsPreventivoFoto: { none: { ordenDeTrabajo: PREVENTIVA } },
};

// Chequeo final, ya con las filas borradas: no debe quedar NINGUNA referencia.
const SIN_NINGUN_USO = {
  ...SIN_USO_QUE_SE_CONSERVA,
  ordenesDeTrabajo: { none: {} },
  ordenesTrabajoFoto: { none: {} },
  facturas: { none: {} },
  derivacionesExternas: { none: {} },
  itemsPreventivoFoto: { none: {} },
  ordenesCompraFactura: { none: {} },
  ordenCompraItemsFoto: { none: {} },
  presupuestosCompra: { none: {} },
};

// Tablas que NO deben cambiar de cantidad. Si alguna cambia dentro de la
// transacción, se aborta y no se borra nada. (Los archivos se controlan aparte
// porque esos sí se borran.)
async function fotoDeLoIntocable(db: Tx, empresaId: string) {
  const e = { empresaId };
  return {
    usuarios: await db.usuario.count({ where: e }),
    vehiculos: await db.vehiculo.count({ where: e }),
    planesMantenimiento: await db.planMantenimiento.count({ where: { vehiculo: { empresaId } } }),
    articulosPanol: await db.articuloPanol.count({ where: e }),
    stockPanolTotal: (await db.articuloPanol.aggregate({ where: e, _sum: { stockActual: true } }))._sum.stockActual ?? 0,
    documentos: await db.documento.count({ where: e }),
    eventosRuta: await db.eventoRuta.count({ where: e }),
    checklistsRealizados: await db.checklistRealizado.count({ where: { vehiculo: { empresaId } } }),
    cargasCombustible: await db.cargaCombustible.count({ where: e }),
    gastos: await db.gasto.count({ where: e }),
    notificaciones: await db.notificacion.count({ where: e }),
  };
}

async function main() {
  const nombreEmpresa = process.argv[2];
  const confirmado = process.argv.includes("--confirmo");
  if (!nombreEmpresa || nombreEmpresa.startsWith("--")) {
    console.error('Uso: npx tsx scripts/limpiar-ot-oc-empresa.ts "Nombre de la empresa" [--confirmo]');
    process.exit(1);
  }

  const urlDestino = process.env.DATABASE_URL ?? "";
  const destino = urlDestino.replace(/:[^:@]+@/, ":***@");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: urlDestino }) });

  try {
    const candidatas = await prisma.empresa.findMany({
      where: { nombre: { contains: nombreEmpresa, mode: "insensitive" } },
      select: { id: true, nombre: true },
    });
    if (candidatas.length !== 1) {
      console.error(
        candidatas.length === 0
          ? `No se encontró ninguna empresa cuyo nombre contenga "${nombreEmpresa}" en ${destino}.`
          : `"${nombreEmpresa}" coincide con ${candidatas.length} empresas (${candidatas.map((c) => c.nombre).join(", ")}). Usá un nombre más específico.`
      );
      process.exit(1);
    }
    const empresa = candidatas[0];
    const empresaId = empresa.id;

    console.log(`Base: ${destino}`);
    console.log(`Empresa: "${empresa.nombre}" (id: ${empresaId})`);
    console.log(confirmado ? "\nModo: BORRADO REAL (--confirmo)\n" : "\nModo: DRY-RUN (solo conteo, no se borra nada)\n");

    const whereOtBorrar = { empresaId, origen: { not: "PREVENTIVO" as const } };
    const whereOtConservar = { empresaId, origen: "PREVENTIVO" as const };

    const otPorOrigen = await prisma.ordenDeTrabajo.groupBy({
      by: ["origen"],
      where: { empresaId },
      _count: true,
    });
    const otABorrar = await prisma.ordenDeTrabajo.count({ where: whereOtBorrar });
    const otAConservar = await prisma.ordenDeTrabajo.count({ where: whereOtConservar });
    const otAConservarEnPapelera = await prisma.ordenDeTrabajo.count({
      where: { ...whereOtConservar, eliminadoEn: { not: null } },
    });
    const otBorrarPorEstado = await prisma.ordenDeTrabajo.groupBy({ by: ["estado"], where: whereOtBorrar, _count: true });
    const otABorrarEnPapelera = await prisma.ordenDeTrabajo.count({ where: { ...whereOtBorrar, eliminadoEn: { not: null } } });

    const hijosOtBorrar = {
      historial: await prisma.oTHistorialEstado.count({ where: { ordenDeTrabajo: whereOtBorrar } }),
      repuestos: await prisma.oTRepuesto.count({ where: { ordenDeTrabajo: whereOtBorrar } }),
      facturas: await prisma.factura.count({ where: { ordenDeTrabajo: whereOtBorrar } }),
      derivaciones: await prisma.oTDerivacionExterna.count({ where: { ordenDeTrabajo: whereOtBorrar } }),
      itemsPreventivos: await prisma.oTItemPreventivo.count({ where: { ordenDeTrabajo: whereOtBorrar } }),
    };

    const ocTotal = await prisma.ordenCompra.count({ where: { empresaId } });
    const ocEnPapelera = await prisma.ordenCompra.count({ where: { empresaId, eliminadoEn: { not: null } } });
    const ocPorEstado = await prisma.ordenCompra.groupBy({ by: ["estado"], where: { empresaId }, _count: true });
    const ocItems = await prisma.ordenCompraItem.count({ where: { ordenCompra: { empresaId } } });
    const ocPresupuestos = await prisma.presupuestoCompra.count({ where: { ordenCompra: { empresaId } } });
    const ocLigadasAOtQueSeConserva = await prisma.ordenCompra.count({
      where: { empresaId, ordenDeTrabajo: whereOtConservar },
    });

    console.log("ÓRDENES DE TRABAJO de la empresa, por origen:");
    for (const g of otPorOrigen) console.log(`  ${String(g.origen).padEnd(14)} ${g._count}`);
    console.log(`\n  A BORRAR  (origen distinto de PREVENTIVO): ${otABorrar}  (de ellas ${otABorrarEnPapelera} ya en papelera)`);
    for (const g of otBorrarPorEstado) console.log(`      ${String(g.estado).padEnd(22)} ${g._count}`);
    console.log(
      `      con sus hijos: historial ${hijosOtBorrar.historial}, repuestos ${hijosOtBorrar.repuestos}, facturas ${hijosOtBorrar.facturas}, derivaciones ${hijosOtBorrar.derivaciones}, ítems preventivos ${hijosOtBorrar.itemsPreventivos}`
    );
    console.log(`  A CONSERVAR (PREVENTIVO): ${otAConservar}  (de ellas ${otAConservarEnPapelera} en papelera)`);

    console.log(`\nÓRDENES DE COMPRA a borrar: ${ocTotal}  (de ellas ${ocEnPapelera} ya en papelera)`);
    for (const g of ocPorEstado) console.log(`      ${String(g.estado).padEnd(14)} ${g._count}`);
    console.log(`      con sus hijos: ítems ${ocItems}, presupuestos ${ocPresupuestos}`);
    if (ocLigadasAOtQueSeConserva > 0) {
      console.log(
        `      OJO: ${ocLigadasAOtQueSeConserva} de esas OC están asignadas a una OT preventiva que se conserva; la OT queda, la OC se borra.`
      );
    }

    const whereArchivosCandidatos = whereArchivosDeLoQueSeBorra(empresaId);
    const whereArchivosABorrar = { ...whereArchivosCandidatos, ...SIN_USO_QUE_SE_CONSERVA };
    const archivosTotal = await prisma.archivo.count({ where: { empresaId } });
    const archivosCandidatos = await prisma.archivo.count({ where: whereArchivosCandidatos });
    const archivosABorrar = await prisma.archivo.count({ where: whereArchivosABorrar });
    console.log(`\nARCHIVOS (fotos, facturas, presupuestos): la empresa tiene ${archivosTotal}`);
    console.log(`  cuelgan de OC / OT no preventivas: ${archivosCandidatos}`);
    console.log(`  A BORRAR (no los usa nada que se conserva): ${archivosABorrar}`);
    console.log(`  se conservan por seguir en uso en otra parte: ${archivosCandidatos - archivosABorrar}`);
    console.log("  (solo se borra la fila; el archivo físico en Vercel Blob queda)");

    const antes = await fotoDeLoIntocable(prisma, empresaId);
    console.log("\nSE CONSERVA sin tocar (cantidades actuales):");
    for (const [k, v] of Object.entries(antes)) console.log(`  ${k.padEnd(22)} ${v}`);

    if (!confirmado) {
      console.log("\nEsto fue un dry-run. Para borrar de verdad, volvé a correr agregando --confirmo al final.");
      return;
    }

    console.log("\nBorrando (en una sola transacción; si algo cambia fuera de lo previsto, no se borra nada)...");
    await prisma.$transaction(
      async (tx) => {
        // 0) Qué archivos se van a borrar: se decide ANTES de borrar las filas
        //    que los referencian.
        const idsArchivos = (await tx.archivo.findMany({ where: whereArchivosABorrar, select: { id: true } })).map((a) => a.id);
        const archivosAntes = await tx.archivo.count({ where: { empresaId } });

        // 1) OC: primero se corta la referencia circular OC -> presupuesto
        //    aprobado; después el delete arrastra ítems y presupuestos.
        await tx.ordenCompra.updateMany({ where: { empresaId }, data: { presupuestoAprobadoId: null } });
        const oc = await tx.ordenCompra.deleteMany({ where: { empresaId } });
        console.log(`  ordenCompra (+ítems, presupuestos)   ${oc.count} filas borradas`);

        // 2) OT no preventivas: el delete arrastra historial, repuestos,
        //    facturas, derivación, ítems y los vínculos con archivos.
        const ot = await tx.ordenDeTrabajo.deleteMany({ where: whereOtBorrar });
        console.log(`  ordenDeTrabajo (+hijos)              ${ot.count} filas borradas`);

        // 2b) Archivos que quedaron huérfanos. Solo se borran los ya decididos
        //     y únicamente si ya nada los referencia.
        const arch = await tx.archivo.deleteMany({ where: { id: { in: idsArchivos }, empresaId, ...SIN_NINGUN_USO } });
        console.log(`  archivo (fotos/facturas/presupuestos) ${arch.count} filas borradas`);
        if (arch.count !== idsArchivos.length) {
          throw new Error(`Se esperaba borrar ${idsArchivos.length} archivos y se borraron ${arch.count}. Se cancela.`);
        }
        const archivosDespues = await tx.archivo.count({ where: { empresaId } });
        if (archivosAntes - archivosDespues !== arch.count) {
          throw new Error("Cambió la cantidad de archivos más de lo previsto. Se cancela.");
        }

        // 3) Verificación: nada fuera de OT/OC puede haber cambiado, y no
        //    puede quedar ninguna OC ni OT no preventiva.
        const despues = await fotoDeLoIntocable(tx, empresaId);
        const distintos = Object.keys(antes).filter(
          (k) => antes[k as keyof typeof antes] !== despues[k as keyof typeof despues]
        );
        if (distintos.length > 0) {
          throw new Error(`Cambió algo que no debía (${distintos.join(", ")}). Se cancela y no se borra nada.`);
        }
        const sobrantes =
          (await tx.ordenCompra.count({ where: { empresaId } })) + (await tx.ordenDeTrabajo.count({ where: whereOtBorrar }));
        if (sobrantes > 0) throw new Error(`Quedaron ${sobrantes} OT/OC que debían borrarse. Se cancela.`);
        const conservadas = await tx.ordenDeTrabajo.count({ where: whereOtConservar });
        if (conservadas !== otAConservar) {
          throw new Error(`Las OT preventivas pasaron de ${otAConservar} a ${conservadas}. Se cancela.`);
        }
      },
      { timeout: 60_000 }
    );

    console.log(`\nListo. En "${empresa.nombre}" quedaron solo las ${otAConservar} OT de mantenimiento preventivo y 0 órdenes de compra; stock del pañol sin cambios.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
