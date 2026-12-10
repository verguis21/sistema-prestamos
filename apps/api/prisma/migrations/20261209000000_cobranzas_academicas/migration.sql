CREATE TYPE "MedioPago" AS ENUM ('EFECTIVO', 'YAPE', 'TRANSFERENCIA');
ALTER TABLE "Prestamo" ADD COLUMN "moraPendiente" DECIMAL(16,2) NOT NULL DEFAULT 0,
 ADD COLUMN "moraCalculadaHasta" DATE, ADD COLUMN "moraSuspendidaHasta" DATE;
ALTER TABLE "Cuota" ADD COLUMN "capitalPagado" DECIMAL(12,2) NOT NULL DEFAULT 0,
 ADD COLUMN "interesPagado" DECIMAL(12,2) NOT NULL DEFAULT 0;
-- Las cuotas históricas ya marcadas como pagadas mantienen su estado; no inventamos comprobantes.
UPDATE "Cuota" SET "capitalPagado" = "capital", "interesPagado" = "interes" WHERE "estado" = 'PAGADA';
CREATE TABLE "Pago" (
 "id" TEXT NOT NULL PRIMARY KEY, "claveOperacion" TEXT NOT NULL UNIQUE,
 "prestamoId" TEXT NOT NULL REFERENCES "Prestamo"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "cuotaId" TEXT NOT NULL REFERENCES "Cuota"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "agenciaId" TEXT NOT NULL REFERENCES "Agencia"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "trabajadorId" TEXT NOT NULL REFERENCES "Trabajador"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "fechaPago" DATE NOT NULL, "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "medio" "MedioPago" NOT NULL, "referencia" TEXT, "monto" DECIMAL(16,2) NOT NULL,
 "capital" DECIMAL(12,2) NOT NULL, "interes" DECIMAL(12,2) NOT NULL, "mora" DECIMAL(16,2) NOT NULL,
 "capitalPendiente" DECIMAL(12,2) NOT NULL, "moraPendiente" DECIMAL(16,2) NOT NULL,
 CHECK ("monto" > 0 AND "capital" >= 0 AND "interes" >= 0 AND "mora" >= 0 AND "monto" = "capital"+"interes"+"mora")
);
CREATE INDEX "Pago_prestamoId_fechaPago_idx" ON "Pago"("prestamoId","fechaPago");
CREATE INDEX "Pago_cuotaId_idx" ON "Pago"("cuotaId");
CREATE INDEX "Pago_agenciaId_idx" ON "Pago"("agenciaId");
