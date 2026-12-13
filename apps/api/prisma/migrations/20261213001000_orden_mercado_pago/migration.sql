CREATE TABLE "OrdenMercadoPago" (
    "id" TEXT NOT NULL,
    "prestamoId" TEXT NOT NULL,
    "cuotaId" TEXT NOT NULL,
    "trabajadorId" TEXT NOT NULL,
    "agenciaId" TEXT NOT NULL,
    "monto" DECIMAL(16,2) NOT NULL,
    "modo" TEXT NOT NULL,
    "medio" "MedioPago" NOT NULL,
    "proveedorId" TEXT,
    "url" TEXT,
    "estado" TEXT NOT NULL DEFAULT 'PENDIENTE',
    "motivo" TEXT,
    "solicitud" JSONB NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrdenMercadoPago_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OrdenMercadoPago_proveedorId_key" ON "OrdenMercadoPago"("proveedorId");
CREATE INDEX "OrdenMercadoPago_prestamoId_cuotaId_modo_creadoEn_idx"
    ON "OrdenMercadoPago"("prestamoId", "cuotaId", "modo", "creadoEn");
