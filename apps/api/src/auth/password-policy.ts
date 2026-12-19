import { BadRequestException } from '@nestjs/common';

export const bcryptPasswordMaxBytes = 72;
export const accountPasswordMinCharacters = 12;
export const accountPasswordMaxCharacters = 128;

export function passwordFitsBcrypt(password: string) {
  return Buffer.byteLength(password, 'utf8') <= bcryptPasswordMaxBytes;
}

export function assertNewPasswordPolicy(password: string) {
  if (password.length < accountPasswordMinCharacters) {
    throw new BadRequestException(
      `A nova senha deve ter ao menos ${accountPasswordMinCharacters} caracteres.`,
    );
  }

  if (password.length > accountPasswordMaxCharacters || !passwordFitsBcrypt(password)) {
    throw new BadRequestException(
      `A nova senha deve ter no máximo ${bcryptPasswordMaxBytes} bytes em UTF-8.`,
    );
  }
}

export function getBcryptRounds(value: string | undefined) {
  const parsed = Number(value ?? '12');
  return Number.isInteger(parsed) && parsed >= 12 && parsed <= 15 ? parsed : 12;
}
