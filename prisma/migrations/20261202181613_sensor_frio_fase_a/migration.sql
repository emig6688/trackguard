-- AlterTable
ALTER TABLE "Empresa" ADD COLUMN     "minutosToleranciaFrio" INTEGER NOT NULL DEFAULT 5;

-- AlterTable
ALTER TABLE "SensorFrio" ADD COLUMN     "entradaEquipoFrio" INTEGER,
ADD COLUMN     "equipoFrioInvertido" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "fueraDeRangoDesde" TIMESTAMP(3),
ADD COLUMN     "ultimoOdometroM" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "TelemetriaCruda" (
    "id" TEXT NOT NULL,
    "recibidoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispositivoId" TEXT,
    "payload" JSONB NOT NULL,
    "resultado" TEXT NOT NULL,

    CONSTRAINT "TelemetriaCruda_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TelemetriaCruda_recibidoEn_idx" ON "TelemetriaCruda"("recibidoEn");
