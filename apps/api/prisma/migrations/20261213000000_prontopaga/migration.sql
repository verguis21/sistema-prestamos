ALTER TYPE "MedioPago" ADD VALUE 'TARJETA';

CREATE TABLE "CobroProntoPaga" (
    "id" TEXT NOT NULL,
    "prestamoId" TEXT NOT NULL REFERENCES "Prestamo"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "cuotaId" TEXT NOT NULL REFERENCES "Cuota"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "trabajadorId" TEXT NOT NULL REFERENCES "Trabajador"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "agenciaId" TEXT NOT NULL REFERENCES "Agencia"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "monto" DECIMAL(16,2) NOT NULL,
    "medio" "MedioPago" NOT NULL,
    "ambiente" TEXT NOT NULL,
    "uid" TEXT,
    "url" TEXT,
    "estado" TEXT NOT NULL DEFAULT 'PENDIENTE',
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CobroProntoPaga_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CobroProntoPaga_uid_key" ON "CobroProntoPaga"("uid");
CREATE INDEX "CobroProntoPaga_prestamoId_cuotaId_creadoEn_idx" ON "CobroProntoPaga"("prestamoId", "cuotaId", "creadoEn");
