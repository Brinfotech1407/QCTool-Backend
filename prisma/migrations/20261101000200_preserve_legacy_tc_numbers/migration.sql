-- Historical exports used QC-{batchNumber} for every customer in a batch.
-- Preserve those originals; only newly issued certificate numbers are unique.
DROP INDEX "IssuedTc_companyId_number_key";
CREATE INDEX "IssuedTc_companyId_number_idx" ON "IssuedTc"("companyId", "number");
CREATE UNIQUE INDEX "IssuedTc_new_number_key" ON "IssuedTc"("companyId", "number") WHERE "legacy" = false;
