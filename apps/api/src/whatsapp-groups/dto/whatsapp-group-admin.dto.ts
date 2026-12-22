import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class WhatsAppGroupAdminBaseDto {
  @IsUUID() connectionId!: string;
  @IsUUID() requestId!: string;
}

export class WhatsAppGroupAdminOperationConnectionDto {
  @IsUUID() connectionId!: string;
}

export class CreateWhatsAppGroupDto extends WhatsAppGroupAdminBaseDto {
  @IsString() @MaxLength(100) name!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(256) @IsString({ each: true }) participants!: string[];
}

export class UpdateWhatsAppGroupParticipantsDto extends WhatsAppGroupAdminBaseDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(256) @IsString({ each: true }) phones!: string[];
  @IsIn(['add', 'remove', 'promote', 'demote']) action!: 'add' | 'remove' | 'promote' | 'demote';
  @IsOptional() @IsBoolean() confirmed?: boolean;
}

export class UpdateWhatsAppGroupNameDto extends WhatsAppGroupAdminBaseDto {
  @IsString() @MaxLength(100) name!: string;
}

export class UpdateWhatsAppGroupDescriptionDto extends WhatsAppGroupAdminBaseDto {
  @IsString() @MaxLength(2048) description!: string;
}

export class UpdateWhatsAppGroupPhotoDto extends WhatsAppGroupAdminBaseDto {
  @IsString() image!: string;
}

export class LeaveWhatsAppGroupDto extends WhatsAppGroupAdminBaseDto {
  @IsBoolean() confirmed!: boolean;
}
