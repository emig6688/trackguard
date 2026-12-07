-- AlterEnum
ALTER TYPE "TipoNotificacion" ADD VALUE 'SENSOR_FRIO_SIN_SENAL';
ALTER TYPE "TipoNotificacion" ADD VALUE 'SENSOR_FRIO_SIN_TEMPERATURA';

-- AlterTable
ALTER TABLE "Empresa" ADD COLUMN     "avisarRecuperacionFrio" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "minutosSinSenalFrio" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "minutosSinTemperaturaFrio" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "SensorFrio" ADD COLUMN     "sinSenalDesde" TIMESTAMP(3),
ADD COLUMN     "sinTemperaturaDesde" TIMESTAMP(3);
