import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../common/prisma/prisma.service';
import { activateReferralContingency } from './referral-runtime-control';
import { referralRuntimeMode } from './referral-runtime-mode';

@Injectable()
export class ReferralRuntimeBootstrapService implements OnApplicationBootstrap {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap() {
    const mode = referralRuntimeMode(
      this.config.get<string>('REFERRAL_RUNTIME_MODE') ?? process.env.REFERRAL_RUNTIME_MODE,
    );
    if (mode !== 'SCHEMA67_CONTINGENCY_READ_ONLY') return;
    await this.prisma.$transaction((tx) => activateReferralContingency(tx));
  }
}
