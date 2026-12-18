import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ReceivableCycleModule } from '../receivable-cycle/receivable-cycle.module';
import { ReferralReconciliationService } from './referral-reconciliation.service';
import { ReferralContingencyReplayService } from './referral-contingency-replay.service';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';
import { ReferralRuntimeBootstrapService } from './referral-runtime-bootstrap.service';

@Module({
  imports: [AuthModule, ReceivableCycleModule],
  controllers: [ReferralsController],
  providers: [
    ReferralsService,
    ReferralReconciliationService,
    ReferralContingencyReplayService,
    ReferralRuntimeBootstrapService,
  ],
  exports: [ReferralsService, ReferralReconciliationService, ReferralContingencyReplayService],
})
export class ReferralsModule {}
