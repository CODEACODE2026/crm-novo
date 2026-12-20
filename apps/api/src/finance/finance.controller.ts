import {
  Body,
  Controller,
  Delete,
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
import { PaymentProviderCode } from '@prisma/client';
import { AdminGuard } from '../auth/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { CancelReceivableDto } from './dto/cancel-receivable.dto';
import { CreateFinancialCategoryDto } from './dto/create-financial-category.dto';
import { CreateManualChargeDto } from './dto/create-manual-charge.dto';
import {
  AuthorizeIdenticalManualChargeAttemptDto,
  AuthorizeNextManualChargeAttemptDto,
  BeginManualChargeConversationAttemptDto,
  CreateConversationManualChargeDto,
  DiscardManualChargeAttemptDto,
} from './dto/manual-charge-conversation-attempt.dto';
import { CreateManualTransactionDto } from './dto/create-manual-transaction.dto';
import {
  CreateReceivablePixDto,
  CreateReceivablesPixDto,
  ReplaceReceivablesPixDto,
} from './dto/create-receivables-pix.dto';
import { FinancialSummaryDto } from './dto/financial-summary.dto';
import { ListFinancialTransactionsDto } from './dto/list-financial-transactions.dto';
import { ListReceivablesDto } from './dto/list-receivables.dto';
import { PaymentIntentsSummaryDto } from './dto/payment-intents-summary.dto';
import { PayReceivableDto } from './dto/pay-receivable.dto';
import { PayReceivablesDto } from './dto/pay-receivables.dto';
import {
  ReconcileReceivablePixDto,
  ReconcileReceivablePixPreviewDto,
} from './dto/reconcile-receivable-pix.dto';
import {
  ConfirmUncertainPixRecoveryDto,
  PreviewUncertainPixRecoveryDto,
} from './dto/recover-uncertain-pix.dto';
import {
  RecoverReceivablePixReplacementDto,
  RecoverReceivablePixReplacementPreviewDto,
  ReplaceReceivablePixDto,
  ReplaceReceivablePixPreviewDto,
} from './dto/replace-receivable-pix.dto';
import {
  SavePaymentProviderCredentialDto,
  SavePaymentProviderWhatsAppPixSettingsDto,
  SavePaymentWebhookSecretDto,
} from './dto/save-payment-provider-credential.dto';
import { UpdateFinancialCategoryDto } from './dto/update-financial-category.dto';
import { UpdateManualTransactionDto } from './dto/update-manual-transaction.dto';
import { FinanceService } from './finance.service';
import { PaymentProviderCredentialsService } from './payments/payment-provider-credentials.service';

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

@UseGuards(JwtAuthGuard, AdminGuard)
@Controller()
export class FinanceController {
  constructor(
    @Inject(FinanceService) private readonly financeService: FinanceService,
    @Inject(PaymentProviderCredentialsService)
    private readonly paymentCredentials: PaymentProviderCredentialsService,
  ) {}

  @Get('financial-categories')
  listCategories() {
    return this.financeService.listCategories();
  }

  @Get('financial-categories/:id')
  getCategory(@Param('id') id: string) {
    return this.financeService.getCategory(id);
  }

  @Post('financial-categories')
  createCategory(@Body() dto: CreateFinancialCategoryDto) {
    return this.financeService.createCategory(dto);
  }

  @Patch('financial-categories/:id')
  updateCategory(@Param('id') id: string, @Body() dto: UpdateFinancialCategoryDto) {
    return this.financeService.updateCategory(id, dto);
  }

  @Delete('financial-categories/:id')
  removeCategory(@Param('id') id: string) {
    return this.financeService.removeCategory(id);
  }

  @Get('receivables')
  listReceivables(@Query() query: ListReceivablesDto) {
    return this.financeService.listReceivables(query);
  }

  @Get('receivables/summary')
  receivablesSummary(@Query() query: ListReceivablesDto) {
    return this.financeService.receivablesSummary(query);
  }

  @Post('receivables/manual-charges')
  createManualCharge(@Body() dto: CreateManualChargeDto, @Req() request: AuthenticatedRequest) {
    return this.financeService.createManualCharge(dto, request.user.id);
  }

  @Post('manual-charge-attempts')
  beginManualChargeConversationAttempt(
    @Body() dto: BeginManualChargeConversationAttemptDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.beginManualChargeConversationAttempt(dto, request.user.id);
  }

  @Post('manual-charge-attempts/:id/charge')
  createConversationManualCharge(
    @Param('id') id: string,
    @Body() dto: CreateConversationManualChargeDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.createConversationManualCharge(id, dto, request.user.id);
  }

  @Post('manual-charge-attempts/:id/authorize-next')
  authorizeNextManualChargeConversationAttempt(
    @Param('id') id: string,
    @Body() dto: AuthorizeNextManualChargeAttemptDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.authorizeNextManualChargeConversationAttempt(
      id,
      dto,
      request.user.id,
    );
  }

  @Post('manual-charge-attempts/:id/discard-draft')
  discardManualChargeConversationDraft(
    @Param('id') id: string,
    @Body() dto: DiscardManualChargeAttemptDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.discardManualChargeConversationDraft(id, dto, request.user.id);
  }

  @Post('manual-charge-attempts/:id/authorize-identical')
  authorizeIdenticalManualChargeConversationAttempt(
    @Param('id') id: string,
    @Body() dto: AuthorizeIdenticalManualChargeAttemptDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.authorizeIdenticalManualChargeConversationAttempt(
      id,
      dto,
      request.user.id,
    );
  }

  @Get('receivables/:id')
  getReceivable(@Param('id') id: string) {
    return this.financeService.getReceivable(id);
  }

  @Post('receivables/:id/payment')
  payReceivable(
    @Param('id') id: string,
    @Body() dto: PayReceivableDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.payReceivable(id, dto, request.user.id);
  }

  @Post('receivables/payments')
  payReceivables(@Body() dto: PayReceivablesDto, @Req() request: AuthenticatedRequest) {
    return this.financeService.payReceivables(dto, request.user.id);
  }

  @Post('receivables/:id/pix')
  createReceivablePix(
    @Param('id') id: string,
    @Body() dto: CreateReceivablePixDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.createReceivablePix(id, request.user.id, dto, {
      allowInternationalManual: true,
    });
  }

  @Get('receivables/:id/pix/replace-preview')
  previewReceivablePixReplacement(
    @Param('id') id: string,
    @Query() query: ReplaceReceivablePixPreviewDto,
  ) {
    return this.financeService.previewReceivablePixReplacement(id, query);
  }

  @Post('receivables/:id/pix/replace')
  replaceReceivablePix(
    @Param('id') id: string,
    @Body() dto: ReplaceReceivablePixDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.replaceReceivablePix(id, dto, request.user.id, {
      allowInternationalManual: true,
    });
  }

  @Get('receivables/:id/pix/replace-recovery-preview')
  previewReceivablePixReplacementRecovery(
    @Param('id') id: string,
    @Query() query: RecoverReceivablePixReplacementPreviewDto,
  ) {
    return this.financeService.previewReceivablePixReplacementRecovery(id, query);
  }

  @Post('receivables/:id/pix/replace-recovery')
  recoverReceivablePixReplacement(
    @Param('id') id: string,
    @Body() dto: RecoverReceivablePixReplacementDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.recoverReceivablePixReplacement(id, dto, request.user.id);
  }

  @Get('receivables/:id/pix/reconcile-preview')
  previewReceivablePixReconciliation(
    @Param('id') id: string,
    @Query() query: ReconcileReceivablePixPreviewDto,
  ) {
    return this.financeService.previewReceivablePixReconciliation(id, query);
  }

  @Post('receivables/:id/pix/reconcile')
  reconcileReceivablePix(
    @Param('id') id: string,
    @Body() dto: ReconcileReceivablePixDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.reconcileReceivablePix(id, dto, request.user.id);
  }

  @Post('payment-intents/:id/pix-recovery/preview')
  previewUncertainPixRecovery(
    @Param('id') id: string,
    @Body() dto: PreviewUncertainPixRecoveryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.previewUncertainPixRecovery(id, dto, request.user.id);
  }

  @Post('payment-intents/:id/pix-recovery/confirm')
  confirmUncertainPixRecovery(
    @Param('id') id: string,
    @Body() dto: ConfirmUncertainPixRecoveryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.confirmUncertainPixRecovery(id, dto, request.user.id);
  }

  @Post('receivables/pix')
  createReceivablesPix(@Body() dto: CreateReceivablesPixDto, @Req() request: AuthenticatedRequest) {
    return this.financeService.createReceivablesPix(dto, request.user.id, {
      allowInternationalManual: true,
    });
  }

  @Post('receivables/pix/replace')
  replaceReceivablesPix(
    @Body() dto: ReplaceReceivablesPixDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.replaceReceivablesPix(dto, request.user.id, {
      allowInternationalManual: true,
    });
  }

  @Get('receivables/:id/payment-intents')
  listPaymentIntents(@Param('id') id: string) {
    return this.financeService.listPaymentIntents(id);
  }

  @Get('payment-intents/summary')
  paymentIntentsSummary(@Query() query: PaymentIntentsSummaryDto) {
    return this.financeService.paymentIntentsSummary(query);
  }

  @Get('payment-intents/:id/pix-copy')
  resolvePaymentIntentPixCopy(@Param('id') id: string) {
    return this.financeService.resolvePaymentIntentPixCopy(id);
  }

  @Post('payment-intents/:id/sync')
  syncPaymentIntent(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.financeService.syncPaymentIntent(id, request.user.id);
  }

  @Post('payment-intents/:id/mock-confirm')
  confirmMockPaymentIntent(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.financeService.confirmMockPaymentIntent(id, request.user.id);
  }

  @Post('payment-intents/:id/cancel')
  cancelPaymentIntent(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.financeService.cancelPaymentIntent(id, request.user.id);
  }

  @Post('receivables/:id/cancel')
  cancelReceivable(
    @Param('id') id: string,
    @Body() dto: CancelReceivableDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.financeService.cancelReceivable(id, dto, request.user.id);
  }

  @Get('financial-transactions')
  listTransactions(@Query() query: ListFinancialTransactionsDto) {
    return this.financeService.listTransactions(query);
  }

  @Get('financial-transactions/:id')
  getTransaction(@Param('id') id: string) {
    return this.financeService.getTransaction(id);
  }

  @Post('financial-transactions/entries')
  createEntry(@Body() dto: CreateManualTransactionDto, @Req() request: AuthenticatedRequest) {
    return this.financeService.createManualEntry(dto, request.user.id);
  }

  @Post('financial-transactions/expenses')
  createExpense(@Body() dto: CreateManualTransactionDto, @Req() request: AuthenticatedRequest) {
    return this.financeService.createManualExpense(dto, request.user.id);
  }

  @Patch('financial-transactions/:id')
  updateTransaction(@Param('id') id: string, @Body() dto: UpdateManualTransactionDto) {
    return this.financeService.updateManualTransaction(id, dto);
  }

  @Delete('financial-transactions/:id')
  removeTransaction(@Param('id') id: string) {
    return this.financeService.removeManualTransaction(id);
  }

  @Get('finance/summary')
  summary(@Query() query: FinancialSummaryDto) {
    return this.financeService.summary(query);
  }

  @Get('payment-provider-credentials')
  listPaymentProviderCredentials() {
    return this.paymentCredentials.list();
  }

  @Post('payment-provider-credentials')
  savePaymentProviderCredential(@Body() dto: SavePaymentProviderCredentialDto) {
    return this.paymentCredentials.save(dto);
  }

  @Post('payment-provider-credentials/:provider/test')
  testPaymentProviderCredential(@Param('provider') provider: PaymentProviderCode) {
    return this.paymentCredentials.test(provider);
  }

  @Post('payment-provider-credentials/:provider/deactivate')
  deactivatePaymentProviderCredential(@Param('provider') provider: PaymentProviderCode) {
    return this.paymentCredentials.deactivate(provider);
  }

  @Post('payment-provider-credentials/:provider/default')
  setDefaultPaymentProvider(@Param('provider') provider: PaymentProviderCode) {
    return this.paymentCredentials.setDefaultProvider(provider);
  }

  @Patch('payment-provider-credentials/:provider/whatsapp-pix-settings')
  savePaymentProviderWhatsAppPixSettings(
    @Param('provider') provider: PaymentProviderCode,
    @Body() dto: SavePaymentProviderWhatsAppPixSettingsDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.paymentCredentials.saveWhatsAppPixSettings(provider, dto, request.user.id);
  }

  @Post('payment-provider-credentials/:provider/webhook-secret')
  savePaymentWebhookSecret(
    @Param('provider') provider: PaymentProviderCode,
    @Body() dto: SavePaymentWebhookSecretDto,
  ) {
    return this.paymentCredentials.saveWebhookSecret(provider, dto);
  }

  @Post('payment-provider-credentials/:provider/webhook/register')
  registerPaymentWebhook(@Param('provider') provider: PaymentProviderCode) {
    return this.paymentCredentials.registerWebhook(provider);
  }
}
