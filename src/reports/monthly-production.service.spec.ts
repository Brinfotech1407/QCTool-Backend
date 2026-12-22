import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Workbook } from 'exceljs';
import { PrismaService } from '../prisma/prisma.service';
import { MonthlyProductionService, parseReportRange } from './monthly-production.service';

describe('Monthly production report', () => {
  const prisma = {
    company: { findUnique: jest.fn() },
    batchItem: { findMany: jest.fn() },
  };
  let service: MonthlyProductionService;
  const item = (qty: number, status: string, date: string) => ({
    qty, qcTests: [{ status, createdAt: new Date(date) }],
  });

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.company.findUnique.mockResolvedValue({ name: 'Company', tcConfig: { companyName: 'Configured Company' } });
    prisma.batchItem.findMany.mockResolvedValue([]);
    service = new MonthlyProductionService(prisma as unknown as PrismaService);
  });

  it('validates calendar dates and inclusive Kolkata boundaries', () => {
    const range = parseReportRange('2026-10-01', '2026-10-31');
    expect(range.start.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    expect(range.endExclusive.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    for (const [from, to] of [['2026-02-30', '2026-03-01'], ['2026-11-01', '2026-10-01'], ['2026-1-01', '2026-01-31']]) {
      expect(() => parseReportRange(from, to)).toThrow(BadRequestException);
    }
  });

  it('counts only latest PASS items and excludes out-of-period latest records', async () => {
    prisma.batchItem.findMany.mockResolvedValue([
      item(2000, 'PASS', '2026-09-30T18:30:00Z'),
      item(500, 'FAIL', '2026-10-12T00:00:00Z'),
      item(300, 'PENDING', '2026-10-12T00:00:00Z'),
      item(1000, 'PASS', '2026-10-31T18:29:59.999Z'),
      item(700, 'PASS', '2026-10-31T18:30:00Z'),
      item(400, 'PASS', '2026-09-30T18:29:59.999Z'),
    ]);
    const report = await service.getReport('company-1', '2026-10-01', '2026-10-31');
    expect(report.totalProductionMt).toBe(3);
    expect(report.rows[0].productionMt).toBe(3);
    const query = prisma.batchItem.findMany.mock.calls[0][0];
    expect(query.where.customer.batch.companyId).toBe('company-1');
    expect(query.select.qcTests).toMatchObject({ take: 1, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    expect(query.select.qcTests.where).not.toHaveProperty('createdAt');
    expect(query.select.qcTests.where).not.toHaveProperty('status');
  });

  it('includes chronological empty months and labels partial periods across years', async () => {
    const report = await service.getReport('company-1', '2025-12-29', '2026-02-03');
    expect(report.rows.map((row) => row.month)).toEqual(['2025-12', '2026-01', '2026-02']);
    expect(report.rows[0].label).toContain('From 29/12/2025');
    expect(report.rows[2].label).toContain('Till 03/02/2026');
    expect(report.rows.every((row) => row.productionMt === 0 && row.value === null)).toBe(true);
    expect(report.companyName).toBe('Configured Company');
  });

  it('requires company ownership before querying records', async () => {
    await expect(service.getReport(null, '2026-10-01', '2026-10-31')).rejects.toThrow(ForbiddenException);
    expect(prisma.batchItem.findMany).not.toHaveBeenCalled();
  });

  it('writes one template sheet with numeric MT, blank values and complete total formulas', async () => {
    prisma.batchItem.findMany.mockResolvedValue([item(1234.5, 'PASS', '2026-10-05T00:00:00Z')]);
    const report = await service.getReport('company-1', '2026-09-01', '2026-10-31');
    const buffer = await service.exportExcel(report);
    const workbook = new Workbook();
    await workbook.xlsx.load(buffer as never);
    expect(workbook.worksheets).toHaveLength(1);
    const sheet = workbook.worksheets[0];
    expect(sheet.name).toBe(' IS 10773 Marked Production');
    expect(sheet.getCell('C6').value).toBe(1.2345);
    expect(sheet.getCell('D5').value).toBeNull();
    expect(sheet.getCell('D6').value).toBeNull();
    expect(sheet.getCell('C7').value).toEqual({ formula: 'SUM(C5:C6)', result: report.totalProductionMt });
    expect(sheet.getCell('D7').formula).toBe('SUM(D5:D6)');
    expect(sheet.model.merges).toContain('A7:B7');
    expect(sheet.pageSetup.printArea).toBe('A1:D8');
  });
});
