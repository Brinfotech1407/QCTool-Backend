import { Type, Transform } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
export class SalesAllocationDto {
  @IsUUID() itemId: string;
  @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) supplyMt: number;
}
export class SaveSalesDto {
  @IsUUID() tcId: string;
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(100) condition: string;
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(100) billNo: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  billDate: string;
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(999999999)
  supplyMt: number;
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999999999999)
  taxableValue: number;
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(250) partyName: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) address?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100) state?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100) district?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100) city?: string;
  @IsOptional() @Matches(/^\d{6}$/) pinCode?: string;
  @IsOptional() @IsEmail() @MaxLength(254) email?: string;
  @IsOptional() @Matches(/^\+?[0-9][0-9 ()-]{6,19}$/) mobile?: string;
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SalesAllocationDto)
  allocations: SalesAllocationDto[];
  @IsUUID() requestKey: string;
  @IsOptional() @IsInt() @Min(1) version?: number;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason?: string;
}
export class CancelSalesDto {
  @IsInt() @Min(1) version: number;
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(500) reason: string;
}
export class OpeningStockDto {
  @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) @Max(999999999) suppliedMt: number;
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(500) note: string;
}
export class IssueTcDto {
  @IsUUID() customerId: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  legacyNumber?: string;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  legacyDate?: string;
}
export class SalesQueryDto {
  @IsOptional() @IsUUID() companyId?: string;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  fromDate?: string;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  toDate?: string;
  @IsOptional() @IsString() @MaxLength(100) billNo?: string;
  @IsOptional() @IsString() @MaxLength(250) partyName?: string;
  @IsOptional() @IsString() @MaxLength(100) batchNumber?: string;
  @IsOptional() @IsIn(['ACTIVE', 'CANCELLED', 'ALL']) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}
export class StockQueryDto {
  @IsOptional() @IsString() @MaxLength(100) grade?: string;
  @IsOptional() @IsString() @MaxLength(100) condition?: string;
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  supplyMt?: number;
  @IsOptional() @IsUUID() saleId?: string;
}
