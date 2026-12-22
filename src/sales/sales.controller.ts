import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  CancelSalesDto,
  IssueTcDto,
  OpeningStockDto,
  SalesQueryDto,
  SaveSalesDto,
  StockQueryDto,
} from './sales.dto';
import { SalesService } from './sales.service';
import type { SalesUser } from './sales.service';
type Request = { user: SalesUser };
@Controller('sales')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SalesController {
  constructor(private readonly sales: SalesService) {}
  @Get('setup')
  @Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER)
  setup(@Req() req: Request) {
    return this.sales.setup(req.user);
  }
  @Get('stock')
  @Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER)
  stock(@Req() req: Request, @Query() query: StockQueryDto) {
    return this.sales.stock(req.user, query);
  }
  @Post('opening-stock/:itemId')
  @Roles(UserRole.COMPANY_ADMIN)
  opening(
    @Req() req: Request,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: OpeningStockDto,
  ) {
    return this.sales.initialize(req.user, itemId, dto);
  }
  @Post('issue-tc')
  @Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER)
  issue(@Req() req: Request, @Body() dto: IssueTcDto) {
    return this.sales.issue(req.user, dto);
  }
  @Get('export')
  @Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER, UserRole.PLATFORM_ADMIN)
  async export(
    @Req() req: Request,
    @Query() query: SalesQueryDto,
    @Res() res: Response,
  ) {
    const buffer = await this.sales.export(req.user, query);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=IS-10773-Marked-Sales.xlsx`,
    );
    res.send(buffer);
  }
  @Get()
  @Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER, UserRole.PLATFORM_ADMIN)
  list(@Req() req: Request, @Query() query: SalesQueryDto) {
    return this.sales.list(req.user, query);
  }
  @Post()
  @Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER)
  create(@Req() req: Request, @Body() dto: SaveSalesDto) {
    return this.sales.save(req.user, dto);
  }
  @Get(':id')
  @Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER, UserRole.PLATFORM_ADMIN)
  detail(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: SalesQueryDto,
  ) {
    return this.sales.detail(req.user, id, query.companyId);
  }
  @Patch(':id')
  @Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER)
  update(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveSalesDto,
  ) {
    return this.sales.save(req.user, dto, id);
  }
  @Post(':id/cancel')
  @Roles(UserRole.COMPANY_ADMIN, UserRole.QC_USER)
  cancel(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelSalesDto,
  ) {
    return this.sales.cancel(req.user, id, dto);
  }
}
