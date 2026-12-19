import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { accountPasswordMaxCharacters } from '../password-policy';

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(accountPasswordMaxCharacters)
  password!: string;
}
