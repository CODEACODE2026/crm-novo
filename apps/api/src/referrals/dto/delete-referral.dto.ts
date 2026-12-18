import { IsISO8601, IsString, MinLength } from 'class-validator';

export class DeleteReferralDto {
  @IsString()
  @MinLength(3)
  reason!: string;

  @IsISO8601()
  expectedUpdatedAt!: string;
}
