import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { ApplyReferralRewardDto } from './dto/apply-referral-reward.dto';
import { CancelReferralDto } from './dto/cancel-referral.dto';
import { CreateReferralDto } from './dto/create-referral.dto';
import { DeleteReferralDto } from './dto/delete-referral.dto';
import { ListReferralsDto } from './dto/list-referrals.dto';
import { UpdateReferralDto } from './dto/update-referral.dto';
import { ReferralsService } from './referrals.service';

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('referrals')
export class ReferralsController {
  constructor(@Inject(ReferralsService) private readonly referralsService: ReferralsService) {}

  @Get()
  list(@Query() query: ListReferralsDto) {
    return this.referralsService.list(query);
  }

  @Get('summary')
  summary(@Query() query: ListReferralsDto) {
    return this.referralsService.summary(query);
  }

  @Get(':id/reward-options')
  rewardOptions(@Param('id') id: string) {
    return this.referralsService.rewardOptions(id);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.referralsService.get(id);
  }

  @Post()
  create(@Body() dto: CreateReferralDto, @Req() request: AuthenticatedRequest) {
    return this.referralsService.createManual(dto, request.user.id);
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateReferralDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.referralsService.update(id, dto, request.user.id);
  }

  @Post(':id/apply-reward')
  applyReward(
    @Param('id') id: string,
    @Body() dto: ApplyReferralRewardDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.referralsService.applyReward(id, dto, request.user.id);
  }

  @Post(':id/cancel')
  cancel(
    @Param('id') id: string,
    @Body() dto: CancelReferralDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.referralsService.cancel(id, dto, request.user.id);
  }

  @Post(':id/delete')
  delete(
    @Param('id') id: string,
    @Body() dto: DeleteReferralDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.referralsService.delete(id, dto, request.user.id);
  }
}
