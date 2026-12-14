CREATE TABLE "Caja" (
    "id" TEXT NOT NULL,
    "trabajadorId" TEXT NOT NULL,
    "agenciaId" TEXT NOT NULL,
    "abiertaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cerradaEn" TIMESTAMP(3),
    "montoApertura" DECIMAL(12,2) NOT NULL,
    "efectivoContado" DECIMAL(12,2),
    CONSTRAINT "Caja_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Caja_trabajadorId_fkey" FOREIGN KEY ("trabajadorId") REFERENCES "Trabajador"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Caja_agenciaId_fkey" FOREIGN KEY ("agenciaId") REFERENCES "Agencia"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "Caja_trabajadorId_cerradaEn_idx" ON "Caja"("trabajadorId", "cerradaEn");
CREATE UNIQUE INDEX "Caja_trabajador_abierta_key" ON "Caja"("trabajadorId") WHERE "cerradaEn" IS NULL;

ALTER TABLE "Prestamo" ADD COLUMN "cajaId" TEXT;
ALTER TABLE "Pago" ADD COLUMN "cajaId" TEXT;
ALTER TABLE "Prestamo" ADD CONSTRAINT "Prestamo_cajaId_fkey" FOREIGN KEY ("cajaId") REFERENCES "Caja"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Pago" ADD CONSTRAINT "Pago_cajaId_fkey" FOREIGN KEY ("cajaId") REFERENCES "Caja"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Prestamo_cajaId_idx" ON "Prestamo"("cajaId");
CREATE INDEX "Pago_cajaId_idx" ON "Pago"("cajaId");
