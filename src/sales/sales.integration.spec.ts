import { randomUUID } from 'crypto';
import { ConflictException } from '@nestjs/common';
import { PrismaClient, UserRole } from '@prisma/client';
import { Workbook } from 'exceljs';
import { PrismaService } from '../prisma/prisma.service';
import { QcTestsService } from '../qc-tests/qc-tests.service';
import { RuleEngineService } from '../rule-engine/rule-engine.service';
import { SalesService } from './sales.service';
import type { SaveSalesDto } from './sales.dto';
import { BatchService } from '../batch/batch.service';

const target = process.env.SALES_TEST_DATABASE_URL;
// Never run this fixture against a developer or production database by accident.
const safe =
  target && new URL(target).pathname.startsWith('/qc_sales_module_test_');
const integration = safe ? describe : describe.skip;
jest.setTimeout(30000);
integration('Sales PostgreSQL transactions', () => {
  let db: PrismaClient, service: SalesService, qc: QcTestsService;
  let companyId: string,
    userId: string,
    customerId: string,
    secondCustomerId: string,
    itemId: string,
    secondItemId: string,
    batchId: string,
    tcId: string,
    ruleId: string;
  let user: { sub: string; companyId: string; role: UserRole };
  let firstSale: Awaited<ReturnType<SalesService['save']>>;
  const payload = (
    amount: number,
    extra: Partial<SaveSalesDto> = {},
  ): SaveSalesDto => ({
    tcId,
    condition: 'Hard',
    billNo: 'TEST-BILL',
    billDate: '2026-11-01',
    supplyMt: amount,
    taxableValue: 100,
    partyName: 'Different sales party',
    requestKey: randomUUID(),
    allocations: [{ itemId, supplyMt: amount }],
    ...extra,
  });
  beforeAll(async () => {
    db = new PrismaClient({ datasourceUrl: target });
    const prisma = db as PrismaService;
    qc = new QcTestsService(prisma, new RuleEngineService());
    service = new SalesService(prisma, qc);
    const company = await db.company.create({
      data: { name: 'Sales test', code: `SALES-${randomUUID()}` },
    });
    companyId = company.id;
    const actor = await db.user.create({
      data: {
        companyId,
        name: 'Sales test admin',
        email: `sales-${randomUUID()}@example.test`,
        password: 'unused',
        role: UserRole.COMPANY_ADMIN,
      },
    });
    userId = actor.id;
    user = { sub: userId, companyId, role: UserRole.COMPANY_ADMIN };
    const standard = await db.standard.create({
      data: { name: 'Sales test', code: randomUUID() },
    });
    const category = await db.testCategory.create({
      data: { name: 'Dimensions', standardId: standard.id },
    });
    const test = await db.test.create({
      data: {
        name: 'Thickness',
        categoryId: category.id,
        parameters: {
          create: {
            name: 'Thickness',
            defaultCriteria: { create: { minValue: 0, maxValue: 10 } },
          },
        },
      },
      include: { parameters: true },
    });
    ruleId = test.parameters[0].id;
    const batch = await db.batch.create({
      data: {
        batchNumber: `SALES-${randomUUID()}`,
        companyId,
        createdById: userId,
        grade: 'Cu-DHP',
        gradeId: 'Cu-DHP',
        totalQty: 2000,
        requiredQuantity: 2000,
        batchTests: { create: { testId: test.id, sequence: 1 } },
        customers: {
          create: [
            {
              name: 'TC customer',
              items: {
                create: {
                  od: 12,
                  wt: 1,
                  length: 6,
                  qty: 1000,
                  condition: 'Hard',
                },
              },
            },
            {
              name: 'Second customer',
              items: {
                create: {
                  od: 15,
                  wt: 1,
                  length: 6,
                  qty: 1000,
                  condition: 'Soft',
                },
              },
            },
          ],
        },
      },
      include: { customers: { include: { items: true } } },
    });
    batchId = batch.id;
    const first = batch.customers.find((c) => c.name === 'TC customer')!;
    const second = batch.customers.find((c) => c.name === 'Second customer')!;
    customerId = first.id;
    itemId = first.items[0].id;
    secondCustomerId = second.id;
    secondItemId = second.items[0].id;
    for (const [customer, item] of [
      [customerId, itemId],
      [secondCustomerId, secondItemId],
    ])
      await db.qCTest.create({
        data: {
          batchId,
          customerId: customer,
          itemId: item,
          status: 'PASS',
          tests: { create: { ruleId, observed: 1, status: 'PASS' } },
        },
      });
  }, 30000);
  afterAll(async () => {
    await db?.$disconnect();
  });
  it('requires explicit opening stock; enforces one-time initialization and admin-supplied bounds', async () => {
    const tc = await service.issue(user, { customerId });
    tcId = tc.id;
    expect(
      await service.stock(user, {
        grade: 'Cu-DHP',
        condition: 'Hard',
        supplyMt: 0.1,
      }),
    ).toHaveLength(0);
    await expect(
      service.initialize(user, itemId, { suppliedMt: 1.001, note: 'Too high' }),
    ).rejects.toThrow();
    await service.initialize(user, itemId, {
      suppliedMt: 0.1,
      note: 'Historical dispatch before launch',
    });
    await service.initialize(user, secondItemId, {
      suppliedMt: 0,
      note: 'No historical dispatch',
    });
    await expect(
      service.initialize(user, itemId, {
        suppliedMt: 0,
        note: 'Duplicate opening',
      }),
    ).rejects.toThrow(ConflictException);
    const stock = await service.stock(user, {
      grade: 'Cu-DHP',
      condition: 'Hard',
      supplyMt: 0.9,
    });
    expect(stock).toHaveLength(1);
    expect(stock[0]).toMatchObject({ availableMt: 0.9 });
  });
  it('retains permanent TC metadata and gives each batch customer a unique TC', async () => {
    const again = await service.issue(user, { customerId });
    const second = await service.issue(user, { customerId: secondCustomerId });
    expect(again.id).toBe(tcId);
    expect(second.number).not.toBe(again.number);
    const data = await qc.getCustomerTcData(user, batchId, customerId);
    expect(data.issuedTc?.number).toBe(again.number);
    expect(data.issuedTc?.issueDate).toEqual(again.issueDate);
    await expect(db.batch.delete({ where: { id: batchId } })).rejects.toThrow();
  });
  it('rejects forged TC item allocations and incomplete QC without changing the balance', async () => {
    await expect(
      service.save(
        user,
        payload(0.1, {
          allocations: [{ itemId: secondItemId, supplyMt: 0.1 }],
        }),
      ),
    ).rejects.toThrow();
    await expect(
      service.save(user, payload(0.1, { condition: 'Soft' })),
    ).rejects.toThrow();
    const own = await db.batchItem.findUniqueOrThrow({
      where: { id: itemId },
      include: { qcTests: { include: { tests: true } } },
    });
    const record = own.qcTests[0];
    await db.qCTestResult.deleteMany({ where: { qcTestId: record.id } });
    await expect(service.save(user, payload(0.1))).rejects.toThrow();
    await db.qCTestResult.create({
      data: { qcTestId: record.id, ruleId, observed: 1, status: 'PASS' },
    });
  });
  it('serializes concurrent sales so only one can consume the last stock', async () => {
    const attempts = await Promise.allSettled([
      service.save(user, payload(0.6)),
      service.save(user, payload(0.6)),
    ]);
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((a) => a.status === 'rejected')).toHaveLength(1);
    firstSale = (
      attempts.find((a) => a.status === 'fulfilled') as PromiseFulfilledResult<
        typeof firstSale
      >
    ).value;
    const stock = await service.stock(user, {
      condition: 'Hard',
      supplyMt: 0.3,
    });
    expect(stock[0]).toMatchObject({ availableMt: 0.3 });
  });
  it('deduplicates retried submissions, allows repeated bill numbers, and rejects stale edits', async () => {
    const duplicate = await service.save(
      user,
      payload(0.6, { requestKey: firstSale.requestKey }),
    );
    expect(duplicate.id).toBe(firstSale.id);
    await expect(
      service.save(
        user,
        payload(0.2, { version: 9, reason: 'Stale edit' }),
        firstSale.id,
      ),
    ).rejects.toThrow(ConflictException);
    const second = await service.save(user, payload(0.1));
    expect(second.billNo).toBe(firstSale.billNo);
    await service.cancel(user, second.id, {
      version: 1,
      reason: 'Remove secondary test entry',
    });
  });
  it('rolls back an oversupply edit and restores stock on valid correction and cancellation', async () => {
    await expect(
      service.save(
        user,
        payload(1, { version: 1, reason: 'Oversupply' }),
        firstSale.id,
      ),
    ).rejects.toThrow(ConflictException);
    expect((await service.detail(user, firstSale.id)).supplyMt.toNumber()).toBe(
      0.6,
    );
    const edited = await service.save(
      user,
      payload(0.4, { version: 1, reason: 'Correct invoice quantity' }),
      firstSale.id,
    );
    expect(edited.version).toBe(2);
    expect(
      (await service.stock(user, { condition: 'Hard', supplyMt: 0.5 }))[0],
    ).toMatchObject({ availableMt: 0.5 });
    await service.cancel(user, firstSale.id, {
      version: 2,
      reason: 'Cancelled dispatch',
    });
    await expect(
      service.cancel(user, firstSale.id, {
        version: 2,
        reason: 'Repeat cancel',
      }),
    ).rejects.toThrow(ConflictException);
    const detail = await service.detail(user, firstSale.id);
    expect(detail.history.map((h) => h.action)).toEqual([
      'CREATE',
      'EDIT',
      'CANCEL',
    ]);
    expect(
      (await service.stock(user, { condition: 'Hard', supplyMt: 0.9 }))[0],
    ).toMatchObject({ availableMt: 0.9 });
  });
  it('isolates companies and keeps cancelled history out of exports', async () => {
    const stranger = { ...user, companyId: randomUUID() };
    await expect(service.detail(stranger, firstSale.id)).rejects.toThrow();
    const list = await service.list(user, {
      status: 'ALL',
      fromDate: '2026-11-01',
      toDate: '2026-11-01',
    });
    expect(list.total).toBe(2);
    const buffer = await service.export(user, { status: 'ALL' });
    const wb = new Workbook();
    await wb.xlsx.load(buffer as never);
    expect(wb.worksheets[0].rowCount).toBe(6);
  });
  it('initializes new production automatically and safely deletes an unused batch', async () => {
    const batches = new BatchService(db as PrismaService);
    const created = await batches.create(
      { ...user, role: UserRole.QC_USER },
      {
        batchNumber: `NEW-SALES-${randomUUID()}`,
        grade: 'Cu-DHP',
        tubeType: 'Smooth Copper Tube',
        totalQty: 10,
        selectedHits: [],
        customers: [
          {
            name: 'New stock customer',
            items: [
              { od: 12, wt: 1, qty: 10, pcs: 1, condition: 'Hard', length: 6 },
            ],
          },
        ],
      },
    );
    const batchId = (created as { id: string }).id;
    const stock = await db.salesStock.findFirstOrThrow({
      where: { item: { customer: { batchId } } },
    });
    expect(stock.productionKg.toNumber()).toBe(10);
    expect(stock.openingSuppliedKg.toNumber()).toBe(0);
    await batches.deleteBatch(batchId, user);
    expect(await db.batch.findUnique({ where: { id: batchId } })).toBeNull();
  });
  it('preserves repeated original TC numbers for distinct historical customer certificates', async () => {
    const originalNumber = `QC-LEGACY-${randomUUID()}`;
    const issued: string[] = [];
    for (const name of ['Legacy customer A', 'Legacy customer B']) {
      const customer = await db.batchCustomer.create({
        data: {
          batchId,
          name,
          items: {
            create: { od: 12, wt: 1, qty: 10, condition: 'Hard', length: 6 },
          },
        },
        include: { items: true },
      });
      await db.qCTest.create({
        data: {
          batchId,
          customerId: customer.id,
          itemId: customer.items[0].id,
          status: 'PASS',
          tests: { create: { ruleId, observed: 1, status: 'PASS' } },
        },
      });
      const tc = await service.issue(user, {
        customerId: customer.id,
        legacyNumber: originalNumber,
        legacyDate: '2026-10-27',
      });
      expect(tc.number).toBe(originalNumber);
      expect(tc.issueDate.toISOString().slice(0, 10)).toBe('2026-10-27');
      issued.push(tc.id);
    }
    expect(new Set(issued).size).toBe(2);
  });
});
