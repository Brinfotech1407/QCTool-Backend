import { Controller, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import { IsDateString, Matches } from 'class-validator';
import { UserRole } from '@prisma/client';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { MonthlyProductionService } from './monthly-production.service';

export class MonthlyProductionQuery {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  fromDate: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  toDate: string;
}

type ReportRequest = { user: { companyId: string | null } };

@Controller('reports/monthly-production')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER)
export class MonthlyProductionController {
  constructor(private readonly service: MonthlyProductionService) {}

  @Get()
  getReport(@Req() req: ReportRequest, @Query() query: MonthlyProductionQuery) {
    return this.service.getReport(req.user.companyId, query.fromDate, query.toDate);
  }

  @Get('excel')
  async download(@Req() req: ReportRequest, @Query() query: MonthlyProductionQuery, @Res() res: Response) {
    const report = await this.service.getReport(req.user.companyId, query.fromDate, query.toDate);
    const buffer = await this.service.exportExcel(report);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=IS-10773-Marked-Production-${query.fromDate}-to-${query.toDate}.xlsx`);
    res.send(buffer);
  }
}
