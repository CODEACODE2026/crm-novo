import { IsString, MaxLength, MinLength } from 'class-validator';
import { accountPasswordMaxCharacters, accountPasswordMinCharacters } from '../password-policy';

export class ChangePasswordDto {
  @IsString()
  @MaxLength(accountPasswordMaxCharacters)
  currentPassword!: string;

  @IsString()
  @MinLength(accountPasswordMinCharacters)
  @MaxLength(accountPasswordMaxCharacters)
  newPassword!: string;

  @IsString()
  @MinLength(accountPasswordMinCharacters)
  @MaxLength(accountPasswordMaxCharacters)
  confirmation!: string;
}
