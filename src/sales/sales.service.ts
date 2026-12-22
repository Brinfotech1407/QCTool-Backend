import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { Workbook } from 'exceljs';
import { PrismaService } from '../prisma/prisma.service';
import { QcTestsService } from '../qc-tests/qc-tests.service';
import {
  CancelSalesDto,
  IssueTcDto,
  OpeningStockDto,
  SalesQueryDto,
  SaveSalesDto,
  StockQueryDto,
} from './sales.dto';

export type SalesUser = {
  sub: string;
  role: UserRole;
  companyId: string | null;
};
const D = (n: Prisma.Decimal.Value) => new Prisma.Decimal(n);
const mt = (kg: Prisma.Decimal) => kg.div(1000).toNumber();
const today = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
const snapshot = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const saleInclude = {
  allocations: { include: { item: true } },
} satisfies Prisma.SalesEntryInclude;
const customerInclude = {
  batch: true,
  issuedTc: { include: { items: true } },
  items: {
    include: {
      salesStock: true,
      qcTests: {
        orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
        take: 1,
        include: { tests: true },
      },
    },
  },
} satisfies Prisma.BatchCustomerInclude;

export function salesDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException('Invalid calendar date');
  return date;
}
export function validateAllocations(dto: SaveSalesDto) {
  if (
    new Set(dto.allocations.map((a) => a.itemId)).size !==
    dto.allocations.length
  )
    throw new BadRequestException('Duplicate item allocation');
  const sum = dto.allocations.reduce(
    (total, a) => total.plus(a.supplyMt),
    D(0),
  );
  if (!sum.eq(dto.supplyMt))
    throw new BadRequestException(
      'Item allocations must equal Supply Quantity MT',
    );
}

@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly qc: QcTestsService,
  ) {}

  company(user: SalesUser, requested?: string) {
    if (user.role === UserRole.PLATFORM_ADMIN) {
      if (!requested) throw new BadRequestException('Select a company');
      return requested;
    }
    if (!user.companyId)
      throw new ForbiddenException('User is not mapped to a company');
    if (requested && requested !== user.companyId)
      throw new ForbiddenException('Company access denied');
    return user.companyId;
  }

  private async transaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(fn, {
        maxWait: 10000,
        timeout: 30000,
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError) {
        if (e.code === 'P2002')
          throw new ConflictException(
            'This operation was already recorded; refresh and review the existing record',
          );
        if (e.code === 'P2034')
          throw new ConflictException(
            'Stock changed concurrently; refresh and try again',
          );
      }
      throw e;
    }
  }

  // Every allocation mutation locks the same production-item rows in sorted order.
  private async lockItems(tx: Prisma.TransactionClient, ids: string[]) {
    if (ids.length)
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "BatchItem" WHERE id IN (${Prisma.join([...new Set(ids)].sort())}) ORDER BY id FOR UPDATE`,
      );
  }

  private async usedKg(
    tx: Prisma.TransactionClient | PrismaService,
    itemId: string,
    excludingSale?: string,
  ) {
    const total = await tx.salesAllocation.aggregate({
      where: {
        itemId,
        sale: {
          status: 'ACTIVE',
          ...(excludingSale ? { id: { not: excludingSale } } : {}),
        },
      },
      _sum: { quantityKg: true },
    });
    return total._sum.quantityKg ?? D(0);
  }

  async setup(user: SalesUser) {
    const companyId = this.company(user);
    const customers = await this.prisma.batchCustomer.findMany({
      where: { batch: { companyId } },
      include: customerInclude,
      orderBy: [{ batchId: 'asc' }, { id: 'asc' }],
    });
    return Promise.all(
      customers.map(async (customer) => ({
        id: customer.id,
        name: customer.name,
        batchId: customer.batchId,
        batchNumber: customer.batch.batchNumber,
        grade: customer.batch.grade || customer.batch.gradeId,
        tc: customer.issuedTc,
        items: await Promise.all(
          customer.items.map(async (item) => {
            const used = await this.usedKg(this.prisma, item.id);
            return {
              id: item.id,
              od: item.od,
              wt: item.wt,
              length: item.length,
              condition: item.condition,
              productionMt: Number(item.qty) / 1000,
              initialized: !!item.salesStock,
              openingSuppliedMt: item.salesStock
                ? mt(item.salesStock.openingSuppliedKg)
                : null,
              suppliedMt: mt(used),
              availableMt: item.salesStock
                ? mt(
                    item.salesStock.productionKg
                      .minus(item.salesStock.openingSuppliedKg)
                      .minus(used),
                  )
                : null,
              opening: item.salesStock,
              qcStatus: (await this.qc.salesItemEligibility(
                this.prisma,
                customer.batch,
                item,
              ))
                ? 'PASS'
                : 'INCOMPLETE_OR_FAIL',
            };
          }),
        ),
      })),
    );
  }

  async initialize(user: SalesUser, itemId: string, dto: OpeningStockDto) {
    const companyId = this.company(user);
    return this.transaction(async (tx) => {
      await this.lockItems(tx, [itemId]);
      const item = await tx.batchItem.findFirst({
        where: { id: itemId, customer: { batch: { companyId } } },
        include: { salesStock: true },
      });
      if (!item) throw new NotFoundException('Item not found');
      if (item.salesStock)
        throw new ConflictException(
          'Opening stock is already initialized and cannot be overwritten',
        );
      const production = D(item.qty).toDecimalPlaces(3);
      const opening = D(dto.suppliedMt).times(1000);
      if (opening.gt(production) || production.lte(0))
        throw new BadRequestException(
          'Opening supplied quantity must not exceed production',
        );
      return tx.salesStock.create({
        data: {
          itemId,
          productionKg: production,
          openingSuppliedKg: opening,
          initializedById: user.sub,
          note: dto.note,
        },
      });
    });
  }

  async issue(user: SalesUser, dto: IssueTcDto) {
    const companyId = this.company(user);
    const legacy = !!dto.legacyNumber || !!dto.legacyDate;
    if (
      legacy &&
      (user.role !== UserRole.COMPANY_ADMIN ||
        !dto.legacyNumber ||
        !dto.legacyDate)
    )
      throw new BadRequestException(
        'Company Admin must provide both original TC number and date',
      );
    if (dto.legacyDate && dto.legacyDate > today())
      throw new BadRequestException('Original TC date cannot be in the future');
    return this.transaction(async (tx) => {
      const ref = await tx.batchCustomer.findFirst({
        where: { id: dto.customerId, batch: { companyId } },
      });
      if (!ref) throw new NotFoundException('Batch customer not found');
      await tx.$queryRaw`SELECT id FROM "Batch" WHERE id = ${ref.batchId} FOR UPDATE`;
      const customer = await tx.batchCustomer.findUniqueOrThrow({
        where: { id: ref.id },
        include: customerInclude,
      });
      if (customer.issuedTc) return customer.issuedTc;
      await this.lockItems(
        tx,
        customer.items.map((i) => i.id),
      );
      if (!customer.items.length)
        throw new BadRequestException('No production items available');
      for (const item of customer.items) {
        if (!(await this.qc.salesItemEligibility(tx, customer.batch, item)))
          throw new BadRequestException(
            'All TC items must have complete PASS QC before issuance',
          );
      }
      const issued = await tx.issuedTc.findMany({
        where: { customer: { batchId: ref.batchId } },
        select: { sequence: true },
      });
      let sequence = Math.max(0, ...issued.map((t) => t.sequence)) + 1;
      let newNumber = `QC-${customer.batch.batchNumber}-${String(sequence).padStart(2, '0')}`;
      if (!legacy) {
        while (
          await tx.issuedTc.findFirst({
            where: { companyId, number: newNumber },
          })
        ) {
          sequence += 1;
          newNumber = `QC-${customer.batch.batchNumber}-${String(sequence).padStart(2, '0')}`;
        }
      }
      return tx.issuedTc.create({
        data: {
          companyId,
          customerId: ref.id,
          sequence,
          number: dto.legacyNumber || newNumber,
          issueDate: salesDate(dto.legacyDate || today()),
          legacy,
          issuedById: user.sub,
          items: {
            create: customer.items.map((i) => ({
              itemId: i.id,
              qcTestId: i.qcTests[0].id,
            })),
          },
        },
        include: { items: true },
      });
    });
  }

  async stock(user: SalesUser, query: StockQueryDto) {
    const companyId = this.company(user);
    const customers = await this.prisma.batchCustomer.findMany({
      where: {
        batch: {
          companyId,
          ...(query.grade
            ? {
                OR: [
                  {
                    grade: {
                      equals: query.grade,
                      mode: 'insensitive' as const,
                    },
                  },
                  {
                    grade: '',
                    gradeId: {
                      equals: query.grade,
                      mode: 'insensitive' as const,
                    },
                  },
                ],
              }
            : {}),
        },
        issuedTc: { isNot: null },
      },
      include: customerInclude,
    });
    if (query.saleId) await this.detail(user, query.saleId);
    const choices: unknown[] = [];
    for (const customer of customers) {
      const items: unknown[] = [];
      let available = D(0);
      for (const item of customer.items) {
        if (
          query.condition &&
          item.condition.toLowerCase() !== query.condition.toLowerCase()
        )
          continue;
        if (
          !item.salesStock ||
          !customer.issuedTc!.items.some((t) => t.itemId === item.id)
        )
          continue;
        if (
          !(await this.qc.salesItemEligibility(
            this.prisma,
            customer.batch,
            item,
          ))
        )
          continue;
        const used = await this.usedKg(this.prisma, item.id, query.saleId);
        const remaining = item.salesStock.productionKg
          .minus(item.salesStock.openingSuppliedKg)
          .minus(used);
        if (remaining.lte(0)) continue;
        available = available.plus(remaining);
        items.push({
          id: item.id,
          od: item.od,
          wt: item.wt,
          length: item.length,
          condition: item.condition,
          productionMt: mt(item.salesStock.productionKg),
          suppliedMt: mt(used.plus(item.salesStock.openingSuppliedKg)),
          availableMt: mt(remaining),
        });
      }
      if (
        items.length &&
        (!query.supplyMt || available.gte(D(query.supplyMt).times(1000)))
      )
        choices.push({
          batchId: customer.batchId,
          batchNumber: customer.batch.batchNumber,
          grade: customer.batch.grade || customer.batch.gradeId,
          customerName: customer.name,
          tc: customer.issuedTc,
          availableMt: mt(available),
          items,
        });
    }
    return choices;
  }

  private where(
    companyId: string,
    query: SalesQueryDto,
  ): Prisma.SalesEntryWhereInput {
    if (query.fromDate && query.toDate && query.fromDate > query.toDate)
      throw new BadRequestException('From Date must not be after To Date');
    return {
      companyId,
      ...(query.status !== 'ALL' ? { status: query.status || 'ACTIVE' } : {}),
      ...(query.fromDate || query.toDate
        ? {
            billDate: {
              ...(query.fromDate ? { gte: salesDate(query.fromDate) } : {}),
              ...(query.toDate ? { lte: salesDate(query.toDate) } : {}),
            },
          }
        : {}),
      ...(query.billNo
        ? { billNo: { contains: query.billNo, mode: 'insensitive' } }
        : {}),
      ...(query.partyName
        ? { partyName: { contains: query.partyName, mode: 'insensitive' } }
        : {}),
      ...(query.batchNumber
        ? { batchNumber: { contains: query.batchNumber, mode: 'insensitive' } }
        : {}),
    };
  }

  async list(user: SalesUser, query: SalesQueryDto) {
    const where = this.where(this.company(user, query.companyId), query);
    const page = query.page ?? 1,
      pageSize = query.pageSize ?? 20;
    return this.prisma.$transaction(
      async (tx) => {
        const [items, total, sums] = await Promise.all([
          tx.salesEntry.findMany({
            where,
            include: saleInclude,
            orderBy: [{ billDate: 'desc' }, { id: 'desc' }],
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
          tx.salesEntry.count({ where }),
          tx.salesEntry.aggregate({
            where,
            _sum: { supplyMt: true, taxableValue: true },
          }),
        ]);
        return {
          items,
          total,
          page,
          pageSize,
          totalPages: Math.ceil(total / pageSize),
          totals: sums._sum,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async detail(user: SalesUser, id: string, companyId?: string) {
    const sale = await this.prisma.salesEntry.findFirst({
      where: { id, companyId: this.company(user, companyId) },
      include: {
        ...saleInclude,
        history: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!sale) throw new NotFoundException('Sales entry not found');
    return sale;
  }

  async save(user: SalesUser, dto: SaveSalesDto, id?: string) {
    const companyId = this.company(user);
    validateAllocations(dto);
    salesDate(dto.billDate);
    if (id && (!dto.version || !dto.reason))
      throw new BadRequestException(
        'Version and correction reason are required',
      );
    return this.transaction(async (tx) => {
      // A sale lock prevents two corrections from releasing the same allocation.
      if (id)
        await tx.$queryRaw`SELECT id FROM "SalesEntry" WHERE id = ${id} AND "companyId" = ${companyId} FOR UPDATE`;
      const before = id
        ? await tx.salesEntry.findFirst({
            where: { id, companyId },
            include: saleInclude,
          })
        : null;
      if (id && !before) throw new NotFoundException('Sales entry not found');
      if (
        before &&
        (before.status !== 'ACTIVE' || before.version !== dto.version)
      )
        throw new ConflictException(
          'Entry changed or was cancelled; reload before editing',
        );
      if (!id) {
        const duplicate = await tx.salesEntry.findUnique({
          where: {
            companyId_requestKey: { companyId, requestKey: dto.requestKey },
          },
          include: saleInclude,
        });
        if (duplicate) {
          const fields = [
            'tcId',
            'condition',
            'billNo',
            'partyName',
            'address',
            'state',
            'district',
            'city',
            'pinCode',
            'email',
            'mobile',
          ] as const;
          const sameFields = fields.every(
            (key) => (duplicate[key] || '') === (dto[key] || ''),
          );
          const sameAllocations =
            duplicate.allocations.length === dto.allocations.length &&
            dto.allocations.every((a) =>
              duplicate.allocations.some(
                (old) =>
                  old.itemId === a.itemId &&
                  old.quantityKg.eq(D(a.supplyMt).times(1000)),
              ),
            );
          if (
            !sameFields ||
            !sameAllocations ||
            duplicate.billDate.toISOString().slice(0, 10) !== dto.billDate ||
            !duplicate.supplyMt.eq(dto.supplyMt) ||
            !duplicate.taxableValue.eq(dto.taxableValue)
          )
            throw new ConflictException(
              'This submission was already saved with different values; review the existing entry before correcting it',
            );
          return duplicate;
        }
      }
      await this.lockItems(tx, [
        ...dto.allocations.map((a) => a.itemId),
        ...(before?.allocations.map((a) => a.itemId) ?? []),
      ]);
      const tc = await tx.issuedTc.findFirst({
        where: { id: dto.tcId, companyId },
        include: { items: true, customer: { include: { batch: true } } },
      });
      if (!tc)
        throw new BadRequestException('Issued TC not found for this company');
      const ids = dto.allocations.map((a) => a.itemId);
      const items = await tx.batchItem.findMany({
        where: { id: { in: ids }, customerId: tc.customerId },
        include: {
          salesStock: true,
          qcTests: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 1,
            include: { tests: true },
          },
        },
      });
      if (items.length !== ids.length)
        throw new BadRequestException(
          'Items must belong to the selected TC customer',
        );
      for (const a of dto.allocations) {
        const item = items.find((i) => i.id === a.itemId)!;
        if (
          !tc.items.some((i) => i.itemId === item.id) ||
          !item.salesStock ||
          item.condition.toLowerCase() !== dto.condition.toLowerCase()
        )
          throw new BadRequestException(
            'Item is not covered, initialized, or does not match the condition',
          );
        if (!(await this.qc.salesItemEligibility(tx, tc.customer.batch, item)))
          throw new BadRequestException(
            'Selected item no longer has complete PASS QC',
          );
        const used = await this.usedKg(tx, item.id, id);
        const available = item.salesStock.productionKg
          .minus(item.salesStock.openingSuppliedKg)
          .minus(used);
        if (available.lt(D(a.supplyMt).times(1000)))
          throw new ConflictException(
            `Insufficient stock for item ${item.id}; refresh availability`,
          );
      }
      const data = {
        tcId: tc.id,
        batchNumber: tc.customer.batch.batchNumber,
        grade: tc.customer.batch.grade || tc.customer.batch.gradeId,
        condition: dto.condition,
        tcNumber: tc.number,
        tcDate: tc.issueDate,
        billNo: dto.billNo,
        billDate: salesDate(dto.billDate),
        supplyMt: D(dto.supplyMt),
        taxableValue: D(dto.taxableValue),
        partyName: dto.partyName,
        address: dto.address ?? null,
        state: dto.state ?? null,
        district: dto.district ?? null,
        city: dto.city ?? null,
        pinCode: dto.pinCode ?? null,
        email: dto.email ?? null,
        mobile: dto.mobile ?? null,
      };
      if (before)
        await tx.salesAllocation.deleteMany({ where: { saleId: before.id } });
      const allocations = {
        create: dto.allocations.map((a) => ({
          itemId: a.itemId,
          quantityKg: D(a.supplyMt).times(1000),
        })),
      };
      const sale = before
        ? await tx.salesEntry.update({
            where: { id: before.id },
            data: { ...data, version: { increment: 1 }, allocations },
            include: saleInclude,
          })
        : await tx.salesEntry.create({
            data: {
              ...data,
              companyId,
              requestKey: dto.requestKey,
              createdById: user.sub,
              allocations,
            },
            include: saleInclude,
          });
      await tx.salesAudit.create({
        data: {
          saleId: sale.id,
          action: before ? 'EDIT' : 'CREATE',
          actorId: user.sub,
          reason: dto.reason || 'Sales entry created',
          ...(before ? { before: snapshot(before) } : {}),
          after: snapshot(sale),
        },
      });
      return sale;
    });
  }

  async cancel(user: SalesUser, id: string, dto: CancelSalesDto) {
    const companyId = this.company(user);
    return this.transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SalesEntry" WHERE id = ${id} AND "companyId" = ${companyId} FOR UPDATE`;
      const before = await tx.salesEntry.findFirst({
        where: { id, companyId },
        include: saleInclude,
      });
      if (!before) throw new NotFoundException('Sales entry not found');
      if (before.status !== 'ACTIVE' || before.version !== dto.version)
        throw new ConflictException('Entry changed or was cancelled; reload');
      await this.lockItems(
        tx,
        before.allocations.map((a) => a.itemId),
      );
      const sale = await tx.salesEntry.update({
        where: { id },
        data: { status: 'CANCELLED', version: { increment: 1 } },
        include: saleInclude,
      });
      await tx.salesAudit.create({
        data: {
          saleId: id,
          action: 'CANCEL',
          actorId: user.sub,
          reason: dto.reason,
          before: snapshot(before),
          after: snapshot(sale),
        },
      });
      return sale;
    });
  }

  async export(user: SalesUser, query: SalesQueryDto) {
    const companyId = this.company(user, query.companyId);
    const where = this.where(companyId, { ...query, status: 'ACTIVE' });
    const [company, entries] = await this.prisma.$transaction(
      [
        this.prisma.company.findUnique({
          where: { id: companyId },
          include: { tcConfig: true },
        }),
        this.prisma.salesEntry.findMany({
          where,
          orderBy: [{ billDate: 'asc' }, { id: 'asc' }],
        }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    if (!company) throw new NotFoundException('Company not found');
    const wb = new Workbook();
    wb.creator = 'QC Tool';
    const sheet = wb.addWorksheet('IS 10773 Marked sales', {
      views: [{ state: 'frozen', ySplit: 6 }],
      pageSetup: {
        paperSize: 9,
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
      },
    });
    const headers = [
      'SR.NO.',
      'TC Date',
      'IS Code',
      '',
      'Batch no',
      'Test certificate no',
      'Bill no',
      'Bill date',
      'Supply QTY.MT.',
      'Taxable Value',
      'PARTY NAME',
      'ADDRESS',
      'State',
      'District',
      'city',
      'Pin code',
      'Email id',
      'Mobile no',
      'bis upload (for reference only)',
    ];
    sheet.columns = [
      8, 14, 17, 3, 20, 27, 20, 14, 16, 20, 30, 40, 20, 20, 20, 12, 28, 20, 18,
    ].map((width) => ({ width }));
    for (const [range, label] of [
      ['E1:K1', 'ISI Marked Production Log Book with Consignee detail'],
      ['A2:F2', company.tcConfig?.companyName || company.name],
      [
        'A3:G3',
        `${query.fromDate || 'All dates'} to ${query.toDate || 'All dates'}`,
      ],
      [
        'A4:S4',
        'IS 10773 (Wrought Copper Tubes for Refrigeration and Air-Conditioning Purposes) - ISI Marked Sales',
      ],
      ['A5:J5', 'ISI Marked Production Log Book'],
      ['K5:S5', 'Consignee detail'],
    ]) {
      sheet.mergeCells(range);
      sheet.getCell(range.split(':')[0]).value = label;
    }
    sheet.getRow(6).values = headers;
    entries.forEach((s, i) =>
      sheet.addRow([
        i + 1,
        s.tcDate,
        'IS 10773:2025',
        null,
        s.batchNumber,
        s.tcNumber,
        s.billNo,
        s.billDate,
        Number(s.supplyMt),
        Number(s.taxableValue),
        s.partyName,
        s.address,
        s.state,
        s.district,
        s.city,
        s.pinCode,
        s.email,
        s.mobile,
        null,
      ]),
    );
    for (let row = 1; row <= Math.max(6, sheet.rowCount); row++) {
      sheet.getRow(row).height =
        row === 4 ? 34 : row === 6 ? 44 : row > 6 ? 42 : 26;
      for (let col = 1; col <= 19; col++) {
        const cell = sheet.getCell(row, col);
        cell.font = { name: 'Calibri', size: 11, bold: row <= 6 };
        cell.alignment = {
          vertical: 'middle',
          horizontal: col <= 10 ? 'center' : 'left',
          wrapText: true,
        };
        if (row >= 5)
          cell.border = {
            top: { style: 'thin' },
            bottom: { style: 'thin' },
            left: { style: 'thin' },
            right: { style: 'thin' },
          };
        if (row === 5 || row === 6)
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFE9EFF5' },
          };
        if (row > 6 && [2, 8].includes(col)) cell.numFmt = 'dd/mm/yyyy';
        if (row > 6 && col === 9) cell.numFmt = '0.000';
        if (row > 6 && col === 10) cell.numFmt = '#,##0.00';
      }
    }
    sheet.autoFilter = `A6:S${Math.max(6, sheet.rowCount)}`;
    sheet.pageSetup.printTitlesRow = '1:6';
    sheet.pageSetup.printArea = `A1:S${Math.max(6, sheet.rowCount)}`;
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}
