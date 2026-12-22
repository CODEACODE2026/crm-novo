import { Equals, IsBoolean, IsInt, IsUUID, Min } from 'class-validator';

export class UpdateWhatsAppGroupConnectionScopeDto {
  @IsBoolean()
  authorized!: boolean;

  @Equals(true)
  confirmed!: true;

  @IsUUID()
  requestId!: string;

  @IsInt()
  @Min(0)
  expectedVersion!: number;
}
