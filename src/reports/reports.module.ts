import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { MonthlyProductionController } from './monthly-production.controller';
import { MonthlyProductionService } from './monthly-production.service';

@Module({
  imports: [PrismaModule],
  controllers: [MonthlyProductionController],
  providers: [MonthlyProductionService],
})
export class ReportsModule {}
