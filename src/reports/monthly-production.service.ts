import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Workbook } from 'exceljs';
import { PrismaService } from '../prisma/prisma.service';

const PRODUCT = '(Wrought Copper Tubes for Refrigeration and Air-Conditioning Purposes) IS 10773:2025 ISI MARKED PRODUCT';
const NOTE = 'Note that above data to be taken from the CA with certificate - draft copy CA certificate attached';

export type MonthlyProductionReport = {
  companyName: string;
  fromDate: string;
  toDate: string;
  product: string;
  rows: Array<{ sr: number; month: string; label: string; productionMt: number; value: null }>;
  totalProductionMt: number;
};

export function parseReportRange(fromDate: string, toDate: string) {
  const parse = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) {
      throw new BadRequestException('Dates must use YYYY-MM-DD format');
    }
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw new BadRequestException('Invalid calendar date');
    }
    return date;
  };
  const from = parse(fromDate);
  const to = parse(toDate);
  if (from > to) throw new BadRequestException('From Date must not be after To Date');
  return {
    from,
    to,
    start: new Date(`${fromDate}T00:00:00+05:30`),
    endExclusive: new Date(new Date(`${toDate}T00:00:00+05:30`).getTime() + 86_400_000),
  };
}

@Injectable()
export class MonthlyProductionService {
  constructor(private readonly prisma: PrismaService) {}

  async getReport(companyId: string | null, fromDate: string, toDate: string): Promise<MonthlyProductionReport> {
    if (!companyId) throw new ForbiddenException('User is not mapped to a company');
    const range = parseReportRange(fromDate, toDate);
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { name: true, tcConfig: { select: { companyName: true } } },
    });
    if (!company) throw new NotFoundException('Company not found');

    // Select candidate items by range, but determine their latest QC across ALL dates/statuses.
    // Filtering QC to PASS first would resurrect an older PASS after a later FAIL.
    const items = await this.prisma.batchItem.findMany({
      where: {
        customer: { batch: { companyId } },
        qcTests: { some: { batch: { companyId }, createdAt: { gte: range.start, lt: range.endExclusive } } },
      },
      select: {
        qty: true,
        qcTests: {
          where: { batch: { companyId } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { status: true, createdAt: true },
        },
      },
    });
    const totals = new Map<string, Prisma.Decimal>();
    for (const item of items) {
      const qc = item.qcTests[0];
      if (!qc || qc.status !== 'PASS' || qc.createdAt < range.start || qc.createdAt >= range.endExclusive) continue;
      const month = new Date(qc.createdAt.getTime() + 19_800_000).toISOString().slice(0, 7);
      totals.set(month, (totals.get(month) ?? new Prisma.Decimal(0)).plus(String(item.qty)));
    }
    const rows: MonthlyProductionReport['rows'] = [];
    let totalKg = new Prisma.Decimal(0);
    const cursor = new Date(range.from);
    cursor.setUTCDate(1);
    while (cursor <= range.to) {
      const month = cursor.toISOString().slice(0, 7);
      let label = cursor.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      const suffix: string[] = [];
      if (month === fromDate.slice(0, 7) && range.from.getUTCDate() !== 1) suffix.push(`From ${fromDate.split('-').reverse().join('/')}`);
      const lastDay = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).getUTCDate();
      if (month === toDate.slice(0, 7) && range.to.getUTCDate() !== lastDay) suffix.push(`Till ${toDate.split('-').reverse().join('/')}`);
      if (suffix.length) label += ` (${suffix.join(', ')})`;
      const kg = totals.get(month) ?? new Prisma.Decimal(0);
      totalKg = totalKg.plus(kg);
      rows.push({ sr: rows.length + 1, month, label, productionMt: kg.div(1000).toNumber(), value: null });
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return { companyName: company.tcConfig?.companyName || company.name, fromDate, toDate, product: PRODUCT, rows, totalProductionMt: totalKg.div(1000).toNumber() };
  }

  async exportExcel(report: MonthlyProductionReport) {
    const workbook = new Workbook();
    workbook.creator = 'QC System';
    workbook.calcProperties.fullCalcOnLoad = true;
    const sheet = workbook.addWorksheet(' IS 10773 Marked Production', {
      pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
        margins: { left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 } },
      views: [{ showGridLines: false }],
    });
    sheet.columns = [{ width: 7.855 }, { width: 43.71 }, { width: 10.71 }, { width: 13.855 }];
    for (const row of [1, 2, 3]) sheet.mergeCells(row, 1, row, 4);
    sheet.getCell('A1').value = report.companyName;
    sheet.getCell('A2').value = report.product;
    sheet.getCell('A3').value = `From ${report.fromDate.split('-').reverse().join('/')} To ${report.toDate.split('-').reverse().join('/')}`;
    sheet.getRow(1).height = 24;
    sheet.getRow(2).height = 44;
    sheet.getRow(3).height = 22;
    sheet.getRow(4).values = ['Sr no', 'Month', 'Production\nISI marked (MT.)', 'Value'];
    sheet.getRow(4).height = 46;
    report.rows.forEach((entry, index) => {
      const row = sheet.getRow(5 + index);
      row.values = [entry.sr, entry.label, entry.productionMt, null];
      row.height = entry.label.length > 35 ? 30 : 22;
      row.getCell(3).numFmt = '0.000';
      row.getCell(4).numFmt = '#,##0.00';
    });
    const totalRow = 5 + report.rows.length;
    sheet.mergeCells(totalRow, 1, totalRow, 2);
    sheet.getCell(totalRow, 1).value = 'TOTAL';
    sheet.getCell(totalRow, 3).value = { formula: `SUM(C5:C${totalRow - 1})`, result: report.totalProductionMt };
    sheet.getCell(totalRow, 3).numFmt = '0.000';
    sheet.getCell(totalRow, 4).value = { formula: `SUM(D5:D${totalRow - 1})`, result: 0 };
    sheet.getCell(totalRow, 4).numFmt = '#,##0.00';
    sheet.mergeCells(totalRow + 1, 1, totalRow + 1, 4);
    sheet.getCell(totalRow + 1, 1).value = NOTE;
    sheet.getRow(totalRow + 1).height = 34;
    for (let row = 1; row <= totalRow + 1; row++) {
      for (let col = 1; col <= 4; col++) {
        const cell = sheet.getCell(row, col);
        cell.font = { name: 'Calibri', size: 11, bold: row <= 4 || row === totalRow };
        cell.alignment = { vertical: 'middle', horizontal: row <= 3 ? 'center' : col === 2 || row > totalRow ? 'left' : 'center', wrapText: true };
        cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
      }
    }
    sheet.pageSetup.printArea = `A1:D${totalRow + 1}`;
    sheet.pageSetup.printTitlesRow = '1:4';
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}
