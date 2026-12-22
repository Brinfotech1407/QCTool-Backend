import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { QcTestsModule } from '../qc-tests/qc-tests.module';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';
@Module({
  imports: [PrismaModule, QcTestsModule],
  controllers: [SalesController],
  providers: [SalesService],
})
export class SalesModule {}
