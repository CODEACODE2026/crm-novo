import type { ConfigService } from '@nestjs/config';

export type JwtExpiresIn = '15m' | '1h' | '8h' | '1d' | '7d';

const jwtDurationsMs: Record<JwtExpiresIn, number> = {
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '8h': 8 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};

export function getJwtExpiresIn(config: ConfigService): JwtExpiresIn {
  const configured = config.get<string>('JWT_EXPIRES_IN', '8h') as JwtExpiresIn;
  return configured in jwtDurationsMs ? configured : '8h';
}

export function getJwtExpiresInMs(config: ConfigService) {
  return jwtDurationsMs[getJwtExpiresIn(config)];
}

export function getRefreshExpiresInMs(config: ConfigService) {
  const configured = Number(config.get<string>('AUTH_REFRESH_EXPIRES_DAYS', '7'));
  const days = Number.isInteger(configured) && configured >= 1 && configured <= 30 ? configured : 7;
  return days * 24 * 60 * 60 * 1000;
}

export function getRefreshConcurrencyGraceMs(config: ConfigService) {
  const configured = Number(config.get<string>('AUTH_REFRESH_CONCURRENCY_GRACE_SECONDS', '5'));
  const seconds =
    Number.isInteger(configured) && configured >= 1 && configured <= 15 ? configured : 5;
  return seconds * 1000;
}
