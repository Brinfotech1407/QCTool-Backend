-- CreateTable
CREATE TABLE "SalesStock" (
    "itemId" TEXT NOT NULL,
    "productionKg" DECIMAL(18,3) NOT NULL,
    "openingSuppliedKg" DECIMAL(18,3) NOT NULL,
    "initializedById" TEXT NOT NULL,
    "initializedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT NOT NULL,

    CONSTRAINT "SalesStock_pkey" PRIMARY KEY ("itemId")
);

-- CreateTable
CREATE TABLE "IssuedTc" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "issueDate" DATE NOT NULL,
    "issuedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "legacy" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "IssuedTc_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IssuedTcItem" (
    "tcId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "qcTestId" TEXT NOT NULL,

    CONSTRAINT "IssuedTcItem_pkey" PRIMARY KEY ("tcId","itemId")
);

-- CreateTable
CREATE TABLE "SalesEntry" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "tcId" TEXT NOT NULL,
    "batchNumber" TEXT NOT NULL,
    "grade" TEXT NOT NULL,
    "condition" TEXT NOT NULL,
    "tcNumber" TEXT NOT NULL,
    "tcDate" DATE NOT NULL,
    "billNo" TEXT NOT NULL,
    "billDate" DATE NOT NULL,
    "supplyMt" DECIMAL(18,3) NOT NULL,
    "taxableValue" DECIMAL(18,2) NOT NULL,
    "partyName" TEXT NOT NULL,
    "address" TEXT,
    "state" TEXT,
    "district" TEXT,
    "city" TEXT,
    "pinCode" TEXT,
    "email" TEXT,
    "mobile" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "requestKey" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesAllocation" (
    "id" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "quantityKg" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "SalesAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesAudit" (
    "id" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SalesAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IssuedTc_customerId_key" ON "IssuedTc"("customerId");

-- CreateIndex
CREATE INDEX "IssuedTc_companyId_idx" ON "IssuedTc"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "IssuedTc_companyId_number_key" ON "IssuedTc"("companyId", "number");

-- CreateIndex
CREATE INDEX "SalesEntry_companyId_billDate_idx" ON "SalesEntry"("companyId", "billDate");

-- CreateIndex
CREATE INDEX "SalesEntry_tcId_idx" ON "SalesEntry"("tcId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesEntry_companyId_requestKey_key" ON "SalesEntry"("companyId", "requestKey");

-- CreateIndex
CREATE INDEX "SalesAllocation_itemId_idx" ON "SalesAllocation"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesAllocation_saleId_itemId_key" ON "SalesAllocation"("saleId", "itemId");

-- CreateIndex
CREATE INDEX "SalesAudit_saleId_createdAt_idx" ON "SalesAudit"("saleId", "createdAt");

-- AddForeignKey
ALTER TABLE "SalesStock" ADD CONSTRAINT "SalesStock_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "BatchItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IssuedTc" ADD CONSTRAINT "IssuedTc_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "BatchCustomer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IssuedTcItem" ADD CONSTRAINT "IssuedTcItem_tcId_fkey" FOREIGN KEY ("tcId") REFERENCES "IssuedTc"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IssuedTcItem" ADD CONSTRAINT "IssuedTcItem_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "BatchItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesEntry" ADD CONSTRAINT "SalesEntry_tcId_fkey" FOREIGN KEY ("tcId") REFERENCES "IssuedTc"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesAllocation" ADD CONSTRAINT "SalesAllocation_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "SalesEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesAllocation" ADD CONSTRAINT "SalesAllocation_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "BatchItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesAudit" ADD CONSTRAINT "SalesAudit_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "SalesEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Protect ledger invariants even when data is entered outside the application.
ALTER TABLE "SalesStock" ADD CONSTRAINT "SalesStock_quantities_check"
CHECK ("productionKg" >= 0 AND "openingSuppliedKg" >= 0 AND "openingSuppliedKg" <= "productionKg");
ALTER TABLE "SalesEntry" ADD CONSTRAINT "SalesEntry_values_check"
CHECK ("supplyMt" > 0 AND "taxableValue" >= 0 AND "version" >= 1 AND "status" IN ('ACTIVE', 'CANCELLED'));
ALTER TABLE "SalesAllocation" ADD CONSTRAINT "SalesAllocation_positive_check" CHECK ("quantityKg" > 0);
