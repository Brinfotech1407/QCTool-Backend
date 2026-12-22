import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Workbook } from 'exceljs';
import { SalesService, salesDate, validateAllocations } from './sales.service';
import { SaveSalesDto } from './sales.dto';
import { PrismaService } from '../prisma/prisma.service';
import { QcTestsService } from '../qc-tests/qc-tests.service';

describe('Sales validation, scope and reporting', () => {
  const user = { sub: 'user', companyId: 'company', role: UserRole.QC_USER };
  const prisma = {
    company: { findUnique: jest.fn() },
    salesEntry: { findMany: jest.fn(), count: jest.fn(), aggregate: jest.fn() },
    $transaction: jest.fn(),
  };
  const service = new SalesService(
    prisma as unknown as PrismaService,
    {} as QcTestsService,
  );
  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(async (arg) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    );
  });
  it('uses exact decimal allocations, rejects duplicates and rejects impossible dates', () => {
    const value = {
      supplyMt: 0.3,
      allocations: [
        { itemId: 'a', supplyMt: 0.1 },
        { itemId: 'b', supplyMt: 0.2 },
      ],
    } as SaveSalesDto;
    expect(() => validateAllocations(value)).not.toThrow();
    expect(() => validateAllocations({ ...value, supplyMt: 0.301 })).toThrow(
      BadRequestException,
    );
    expect(() =>
      validateAllocations({
        ...value,
        allocations: [
          { itemId: 'a', supplyMt: 0.1 },
          { itemId: 'a', supplyMt: 0.2 },
        ],
      }),
    ).toThrow(BadRequestException);
    expect(() => salesDate('2026-02-30')).toThrow(BadRequestException);
    expect(salesDate('2026-11-01').toISOString()).toBe(
      '2026-11-01T00:00:00.000Z',
    );
  });
  it('does not permit company overrides and requires platform company selection', () => {
    expect(() => service.company(user, 'other')).toThrow(ForbiddenException);
    expect(() =>
      service.company({ ...user, role: UserRole.PLATFORM_ADMIN }),
    ).toThrow(BadRequestException);
    expect(
      service.company({ ...user, role: UserRole.PLATFORM_ADMIN }, 'selected'),
    ).toBe('selected');
  });
  it('rejects missing quantities, bad contact formats and unsupported precision', async () => {
    const dto = plainToInstance(SaveSalesDto, {
      tcId: 'e8c72488-a641-43a6-802a-e7168eab5cc1',
      requestKey: 'e8c72488-a641-43a6-802a-e7168eab5cc2',
      condition: ' Hard ',
      billNo: ' INV ',
      billDate: '2026-11-01',
      partyName: ' Party ',
      taxableValue: 0,
      supplyMt: 0.1234,
      allocations: [],
      email: 'bad',
      pinCode: '12',
    });
    expect((await validate(dto)).map((e) => e.property)).toEqual(
      expect.arrayContaining(['supplyMt', 'allocations', 'email', 'pinCode']),
    );
    expect(dto.billNo).toBe('INV');
  });
  it('filters register by company, date, status and paging; rejects reversed dates', async () => {
    prisma.salesEntry.findMany.mockResolvedValue([]);
    prisma.salesEntry.count.mockResolvedValue(0);
    prisma.salesEntry.aggregate.mockResolvedValue({
      _sum: { supplyMt: null, taxableValue: null },
    });
    await service.list(user, {
      fromDate: '2026-11-01',
      toDate: '2026-11-30',
      page: 2,
      pageSize: 10,
    });
    expect(prisma.salesEntry.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        companyId: 'company',
        status: 'ACTIVE',
        billDate: { gte: new Date('2026-11-01'), lte: new Date('2026-11-30') },
      },
      skip: 10,
      take: 10,
    });
    await expect(
      service.list(user, { fromDate: '2026-12-01', toDate: '2026-11-30' }),
    ).rejects.toThrow(BadRequestException);
  });
  it('exports all matching active entries with the exact 19 columns and typed dates/numbers', async () => {
    prisma.company.findUnique.mockResolvedValue({
      name: 'Company',
      tcConfig: { companyName: 'Configured Company' },
    });
    prisma.salesEntry.findMany.mockResolvedValue([
      {
        tcDate: new Date('2026-10-27'),
        tcNumber: 'QC-B1-01',
        batchNumber: 'B1',
        billNo: 'INV1',
        billDate: new Date('2026-11-01'),
        supplyMt: new Prisma.Decimal('1.234'),
        taxableValue: new Prisma.Decimal('999.25'),
        partyName: 'Party',
        pinCode: '012345',
      },
    ]);
    const result = await service.export(user, {
      fromDate: '2026-11-01',
      toDate: '2026-11-30',
      status: 'CANCELLED',
      page: 4,
      pageSize: 1,
    });
    const wb = new Workbook();
    await wb.xlsx.load(result as never);
    const sheet = wb.worksheets[0];
    expect(wb.worksheets).toHaveLength(1);
    expect(sheet.name).toBe('IS 10773 Marked sales');
    expect(sheet.getCell('A2').value).toBe('Configured Company');
    expect(sheet.getCell('I7').value).toBe(1.234);
    expect(sheet.getCell('J7').value).toBe(999.25);
    expect(sheet.getCell('B7').value).toEqual(new Date('2026-10-27'));
    expect(sheet.getCell('H7').value).toEqual(new Date('2026-11-01'));
    expect(sheet.getCell('P7').value).toBe('012345');
    expect(sheet.getCell('D7').value).toBeNull();
    expect(sheet.getCell('S7').value).toBeNull();
    expect(sheet.pageSetup.printTitlesRow).toBe('1:6');
    const args = prisma.salesEntry.findMany.mock.calls[0][0];
    expect(args.where.status).toBe('ACTIVE');
    expect(args).not.toHaveProperty('skip');
    expect(args).not.toHaveProperty('take');
  });
});
