import {
  ArgumentsHost,
  Body,
  Catch,
  Controller,
  Delete,
  ExceptionFilter,
  Get,
  Headers,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Patch,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { AdminGuard } from '../auth/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { validateKiragoWebhookToken } from '../config/security';
import { ApproveWhatsAppPendingContactDto } from './dto/approve-whatsapp-pending-contact.dto';
import { ConfigureWhatsAppWebhookDto } from './dto/configure-whatsapp-webhook.dto';
import { UpdateWhatsAppAutoReplyDto } from './dto/update-whatsapp-auto-reply.dto';
import { CreateWhatsAppQuickReplyDto } from './dto/create-whatsapp-quick-reply.dto';
import { CreateWhatsAppConnectionDto } from './dto/create-whatsapp-connection.dto';
import { CreateWhatsAppConversationLabelDto } from './dto/create-whatsapp-conversation-label.dto';
import { EditWhatsAppConversationMessageDto } from './dto/edit-whatsapp-conversation-message.dto';
import { ForwardWhatsAppConversationMessageDto } from './dto/forward-whatsapp-conversation-message.dto';
import { IgnoreWhatsAppPendingContactDto } from './dto/ignore-whatsapp-pending-contact.dto';
import { LinkWhatsAppConversationClientDto } from './dto/link-whatsapp-conversation-client.dto';
import { ListWhatsAppConversationMessagesDto } from './dto/list-whatsapp-conversation-messages.dto';
import { ListWhatsAppConversationsDto } from './dto/list-whatsapp-conversations.dto';
import { ListWhatsAppPendingContactsDto } from './dto/list-whatsapp-pending-contacts.dto';
import { SearchWhatsAppMessagesDto } from './dto/search-whatsapp-messages.dto';
import { SendWhatsAppConversationMessageDto } from './dto/send-whatsapp-conversation-message.dto';
import { SendWhatsAppMessageDto } from './dto/send-whatsapp-message.dto';
import { SendPaymentIntentWhatsAppDto } from './dto/send-payment-intent-whatsapp.dto';
import { ResolvePixWhatsAppDispatchDto } from './dto/resolve-pix-whatsapp-dispatch.dto';
import { AuthorizePixWhatsAppResendDto } from './dto/authorize-pix-whatsapp-resend.dto';
import { SendWhatsAppSavedStickerDto } from './dto/send-whatsapp-saved-sticker.dto';
import { SetWhatsAppConversationLabelsDto } from './dto/set-whatsapp-conversation-labels.dto';
import { SetWhatsAppConversationPresenceDto } from './dto/set-whatsapp-conversation-presence.dto';
import { StartWhatsAppConversationDto } from './dto/start-whatsapp-conversation.dto';
import { UpdateWhatsAppMessageReactionDto } from './dto/update-whatsapp-message-reaction.dto';
import { UpdateWhatsAppQuickReplyDto } from './dto/update-whatsapp-quick-reply.dto';
import { UpdateWhatsAppConversationLabelDto } from './dto/update-whatsapp-conversation-label.dto';
import { WhatsAppMessageContextDto } from './dto/whatsapp-message-context.dto';
import { CreateWhatsAppAttendanceCategoryDto } from './dto/create-whatsapp-attendance-category.dto';
import { ListWhatsAppAttendancesDto } from './dto/list-whatsapp-attendances.dto';
import { ResolveWhatsAppAttendanceDto } from './dto/resolve-whatsapp-attendance.dto';
import { ReconcileWhatsAppConversationContinuityDto } from './dto/reconcile-whatsapp-conversation-continuity.dto';
import { PrepareWhatsAppConversationSuccessorsDto } from './dto/prepare-whatsapp-conversation-successors.dto';
import { CancelWhatsAppConversationPreparationDto } from './dto/cancel-whatsapp-conversation-preparation.dto';
import { UpdateWhatsAppAttendanceCategoryDto } from './dto/update-whatsapp-attendance-category.dto';
import { WhatsAppAttendanceService } from './whatsapp-attendance.service';
import { WhatsAppAttendanceAnalyticsService } from './whatsapp-attendance-analytics.service';
import { WhatsAppAttendanceAnalyticsDto } from './dto/whatsapp-attendance-analytics.dto';
import { WhatsAppQuickRepliesService } from './whatsapp-quick-replies.service';
import { WhatsAppRealtimeService } from './whatsapp-realtime.service';
import { WhatsAppService } from './whatsapp.service';
import { WhatsAppAutoReplyService } from './whatsapp-auto-reply.service';

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

@Catch()
export class WhatsAppMulterExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();

    if (error && typeof error === 'object' && 'code' in error && error.code === 'LIMIT_FILE_SIZE') {
      response.status(413).json({
        statusCode: 413,
        message: 'Arquivo excede o limite maximo de 50 MB permitido para upload.',
        error: 'Payload Too Large',
      });
      return;
    }

    throw error;
  }
}

@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('whatsapp')
export class WhatsAppController {
  constructor(
    @Inject(WhatsAppService) private readonly whatsAppService: WhatsAppService,
    @Inject(WhatsAppQuickRepliesService)
    private readonly quickRepliesService: WhatsAppQuickRepliesService,
    @Inject(WhatsAppRealtimeService) private readonly realtime: WhatsAppRealtimeService,
    @Inject(WhatsAppAutoReplyService)
    private readonly autoReplyService: WhatsAppAutoReplyService,
    @Inject(WhatsAppAttendanceService)
    private readonly attendanceService: WhatsAppAttendanceService,
    @Inject(WhatsAppAttendanceAnalyticsService)
    private readonly attendanceAnalyticsService: WhatsAppAttendanceAnalyticsService,
  ) {}

  @Get('connection')
  getConnection() {
    return this.whatsAppService.getConnection();
  }

  @Get('connections')
  listConnections() {
    return this.whatsAppService.listUsableConnections();
  }

  @Get('connections/business-identities/diagnostic')
  diagnoseBusinessIdentities() {
    return this.whatsAppService.diagnoseBusinessIdentities();
  }

  @Post('connections/:connectionId/business-identity/refresh')
  refreshBusinessIdentity(@Param('connectionId', new ParseUUIDPipe()) connectionId: string) {
    return this.whatsAppService.refreshBusinessIdentity(connectionId);
  }

  @Get('auto-replies')
  listAutoReplies() {
    return this.autoReplyService.listConfigs();
  }

  @Get('connections/:connectionId/auto-reply')
  getAutoReply(@Param('connectionId', new ParseUUIDPipe()) connectionId: string) {
    return this.autoReplyService.getConfig(connectionId);
  }

  @Put('connections/:connectionId/auto-reply')
  updateAutoReply(
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Body() dto: UpdateWhatsAppAutoReplyDto,
  ) {
    return this.autoReplyService.updateConfig(connectionId, dto);
  }

  @Get('connections/:connectionId/labels')
  listConversationLabels(@Param('connectionId', new ParseUUIDPipe()) connectionId: string) {
    return this.whatsAppService.listConversationLabels(connectionId);
  }

  @Post('connections/:connectionId/labels')
  createConversationLabel(
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Body() dto: CreateWhatsAppConversationLabelDto,
  ) {
    return this.whatsAppService.createConversationLabel(connectionId, dto);
  }

  @Patch('connections/:connectionId/labels/:labelId')
  updateConversationLabel(
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Param('labelId', new ParseUUIDPipe()) labelId: string,
    @Body() dto: UpdateWhatsAppConversationLabelDto,
  ) {
    return this.whatsAppService.updateConversationLabel(connectionId, labelId, dto);
  }

  @Delete('connections/:connectionId/labels/:labelId')
  deleteConversationLabel(
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Param('labelId', new ParseUUIDPipe()) labelId: string,
  ) {
    return this.whatsAppService.deleteConversationLabel(connectionId, labelId);
  }

  @Get('connections/:connectionId/attendance-categories')
  listAttendanceCategories(
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Query('activeOnly') activeOnly?: string,
  ) {
    return this.attendanceService.listCategories(connectionId, activeOnly !== 'true');
  }

  @Post('connections/:connectionId/attendance-categories')
  createAttendanceCategory(
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Body() dto: CreateWhatsAppAttendanceCategoryDto,
  ) {
    return this.attendanceService.createCategory(connectionId, dto);
  }

  @Patch('connections/:connectionId/attendance-categories/:categoryId')
  updateAttendanceCategory(
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Param('categoryId', new ParseUUIDPipe()) categoryId: string,
    @Body() dto: UpdateWhatsAppAttendanceCategoryDto,
  ) {
    return this.attendanceService.updateCategory(connectionId, categoryId, dto);
  }

  @Delete('connections/:connectionId/attendance-categories/:categoryId')
  removeAttendanceCategory(
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Param('categoryId', new ParseUUIDPipe()) categoryId: string,
  ) {
    return this.attendanceService.removeCategory(connectionId, categoryId);
  }

  @Get('quick-replies')
  listQuickReplies() {
    return this.quickRepliesService.listActiveForInbox();
  }

  @Get('quick-replies/admin')
  listQuickRepliesAdmin() {
    return this.quickRepliesService.listAdmin();
  }

  @Post('quick-replies')
  createQuickReply(@Body() dto: CreateWhatsAppQuickReplyDto) {
    return this.quickRepliesService.create(dto);
  }

  @Patch('quick-replies/:id')
  updateQuickReply(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateWhatsAppQuickReplyDto,
  ) {
    return this.quickRepliesService.update(id, dto);
  }

  @Delete('quick-replies/:id')
  deleteQuickReply(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.quickRepliesService.remove(id);
  }

  @Post('connection')
  createConnection(@Body() dto: CreateWhatsAppConnectionDto) {
    return this.whatsAppService.provisionConnection(dto);
  }

  @Post('connection/connect')
  connect() {
    return this.whatsAppService.connect();
  }

  @Get('connection/status')
  status() {
    return this.whatsAppService.refreshStatus();
  }

  @Get('connection/qr')
  qr() {
    return this.whatsAppService.getQrCode();
  }

  @Post('connection/disconnect')
  disconnect() {
    return this.whatsAppService.disconnect();
  }

  @Post('connection/logout')
  logout() {
    return this.whatsAppService.logout();
  }

  @Get('connection/webhook')
  getWebhook() {
    return this.whatsAppService.getWebhook();
  }

  @Post('connection/webhook')
  configureWebhook(@Body() dto: ConfigureWhatsAppWebhookDto) {
    return this.whatsAppService.configureWebhook(dto);
  }

  @Post('messages')
  sendMessage(@Body() dto: SendWhatsAppMessageDto, @Req() request: AuthenticatedRequest) {
    return this.whatsAppService.sendManualMessage(dto, request.user.id);
  }

  @Get('messages/search')
  searchConversationMessages(@Query() query: SearchWhatsAppMessagesDto) {
    return this.whatsAppService.searchConversationMessages(query);
  }

  @Get('messages')
  listMessages() {
    return this.whatsAppService.listMessages();
  }

  @Get('conversations')
  listConversations(@Query() query: ListWhatsAppConversationsDto) {
    return this.whatsAppService.listConversations(query);
  }

  @Get('events')
  events(@Req() request: AuthenticatedRequest, @Res() response: Response) {
    this.realtime.subscribe(request, response, request.user);
  }

  @Post('conversations/start')
  startConversation(
    @Body() dto: StartWhatsAppConversationDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.startConversation(dto, request.user.id);
  }

  @Post('conversation-continuities/reconcile')
  reconcileConversationContinuities(
    @Body() dto: ReconcileWhatsAppConversationContinuityDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.reconcileConversationContinuities(dto, request.user.id);
  }

  @Post('conversation-successor-preparations/prepare')
  prepareConversationSuccessors(
    @Body() dto: PrepareWhatsAppConversationSuccessorsDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.prepareConversationSuccessors(dto, request.user.id);
  }

  @Post('conversation-successor-preparations/:id/cancel')
  cancelConversationSuccessorPreparation(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CancelWhatsAppConversationPreparationDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.cancelConversationSuccessorPreparation(
      id,
      dto.reason,
      request.user.id,
    );
  }

  @Get('conversations/:id/messages')
  listConversationMessages(
    @Param('id') id: string,
    @Query() query: ListWhatsAppConversationMessagesDto,
  ) {
    return this.whatsAppService.listConversationMessages(id, query);
  }

  @Put('conversations/:conversationId/labels')
  setConversationLabels(
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: SetWhatsAppConversationLabelsDto,
  ) {
    return this.whatsAppService.setConversationLabels(conversationId, dto);
  }

  @Get('conversations/:conversationId/messages/around/:messageId')
  getConversationMessagesAround(
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Query() query: WhatsAppMessageContextDto,
  ) {
    return this.whatsAppService.getConversationMessagesAround(conversationId, messageId, query);
  }

  @Post('conversations/:id/messages')
  sendConversationMessage(
    @Param('id') id: string,
    @Body() dto: SendWhatsAppConversationMessageDto,
  ) {
    return this.whatsAppService.sendConversationTextMessage(id, dto);
  }

  @Put('conversations/:conversationId/presence')
  setConversationPresence(
    @Param('conversationId') conversationId: string,
    @Body() dto: SetWhatsAppConversationPresenceDto,
  ) {
    return this.whatsAppService.setConversationPresence(conversationId, dto);
  }

  @Put('conversations/:conversationId/messages/:messageId/reaction')
  updateConversationMessageReaction(
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Body() dto: UpdateWhatsAppMessageReactionDto,
  ) {
    return this.whatsAppService.updateConversationMessageReaction(conversationId, messageId, dto);
  }

  @Delete('conversations/:conversationId/messages/:messageId')
  deleteConversationMessage(
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.whatsAppService.deleteConversationMessage(conversationId, messageId);
  }

  @Patch('conversations/:conversationId/messages/:messageId')
  editConversationMessage(
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Body() dto: EditWhatsAppConversationMessageDto,
  ) {
    return this.whatsAppService.editConversationMessage(conversationId, messageId, dto);
  }

  @Post('conversations/:sourceConversationId/messages/:messageId/forward')
  forwardConversationMessage(
    @Param('sourceConversationId', new ParseUUIDPipe()) sourceConversationId: string,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Body() dto: ForwardWhatsAppConversationMessageDto,
  ) {
    return this.whatsAppService.forwardConversationMessage(sourceConversationId, messageId, dto);
  }

  @Post('messages/:id/retry')
  retryConversationMessage(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.whatsAppService.retryConversationMessage(id);
  }

  @Post('messages/:id/save-sticker')
  saveConversationStickerMessage(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.whatsAppService.saveConversationStickerMessage(id);
  }

  @Get('saved-stickers')
  listSavedStickers() {
    return this.whatsAppService.listSavedStickers();
  }

  @Get('saved-stickers/:id/media')
  async downloadSavedStickerMedia(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const media = await this.whatsAppService.downloadSavedStickerMedia(id);
    response.setHeader('Content-Type', media.mimetype);
    response.setHeader('Content-Length', String(media.contentLength));
    response.setHeader(
      'Content-Disposition',
      `${media.disposition}; filename="${media.fileName.replace(/["\\]/g, '_')}"`,
    );
    response.setHeader('Cache-Control', 'private, no-store');

    return new StreamableFile(media.buffer);
  }

  @Delete('saved-stickers/:id')
  deleteSavedSticker(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.whatsAppService.deleteSavedSticker(id);
  }

  @Post('conversations/:conversationId/saved-stickers/:stickerId/send')
  sendSavedSticker(
    @Param('conversationId') conversationId: string,
    @Param('stickerId', new ParseUUIDPipe()) stickerId: string,
    @Body() dto: SendWhatsAppSavedStickerDto,
  ) {
    return this.whatsAppService.sendSavedSticker(conversationId, stickerId, dto);
  }

  @Post('conversations/:id/media')
  @UseFilters(WhatsAppMulterExceptionFilter)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: WhatsAppService.conversationUploadMaxBytes },
    }),
  )
  sendConversationMedia(
    @Param('id') id: string,
    @UploadedFile()
    file: { buffer: Buffer; mimetype: string; originalname: string; size: number } | undefined,
    @Body('caption') caption: string | undefined,
    @Body('requestId') requestId: string | undefined,
    @Body('replyToMessageId') replyToMessageId: string | undefined,
    @Body('mediaKind') mediaKind: string | undefined,
  ) {
    return this.whatsAppService.sendConversationMediaMessage(id, {
      ...(file ? { file } : {}),
      ...(caption !== undefined ? { caption } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
      ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
      ...(mediaKind !== undefined ? { mediaKind } : {}),
    });
  }

  @Post('conversations/:id/voice')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: WhatsAppService.conversationVoiceMaxBytes },
    }),
  )
  sendConversationVoice(
    @Param('id') id: string,
    @UploadedFile()
    file: { buffer: Buffer; mimetype: string; originalname: string; size: number } | undefined,
    @Body('requestId') requestId: string | undefined,
    @Body('durationSeconds') durationSeconds: string | undefined,
  ) {
    return this.whatsAppService.sendConversationVoiceMessage(id, {
      ...(file ? { file } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    });
  }

  @Get('conversations/:conversationId/messages/:messageId/media')
  async downloadConversationMessageMedia(
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const media = await this.whatsAppService.downloadConversationMessageMedia(
      conversationId,
      messageId,
    );
    response.setHeader('Content-Type', media.mimetype);
    response.setHeader('Content-Length', String(media.contentLength));
    response.setHeader(
      'Content-Disposition',
      `${media.disposition}; filename="${media.fileName.replace(/["\\]/g, '_')}"`,
    );
    response.setHeader('Cache-Control', 'private, no-store');

    return new StreamableFile(media.buffer);
  }

  @Post('conversations/:id/link-client')
  linkConversationClient(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LinkWhatsAppConversationClientDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.linkConversationClient(id, dto, request.user.id);
  }

  @Get('conversations/:conversationId/avatar')
  getConversationAvatar(@Param('conversationId') conversationId: string) {
    return this.whatsAppService.getConversationAvatar(conversationId);
  }

  @Get('conversations/:id')
  getConversation(@Param('id') id: string) {
    return this.whatsAppService.getConversation(id);
  }

  @Post('conversations/:id/read')
  markConversationAsRead(@Param('id') id: string) {
    return this.whatsAppService.markConversationAsRead(id);
  }

  @Post('conversations/:id/resolve')
  resolveConversation(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ResolveWhatsAppAttendanceDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.resolveConversation(id, dto, request.user.id);
  }

  @Get('conversations/:id/attendance')
  getActiveAttendance(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.attendanceService.getActiveAttendance(id);
  }

  @Get('conversations/:id/attendances')
  listConversationAttendances(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ListWhatsAppAttendancesDto,
  ) {
    return this.attendanceService.listConversationAttendances(id, query);
  }

  @Get('attendances/analytics')
  attendanceAnalytics(@Query() query: WhatsAppAttendanceAnalyticsDto) {
    return this.attendanceAnalyticsService.analytics(query);
  }

  @Get('attendances/:id')
  getAttendance(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.attendanceService.getAttendance(id);
  }

  @Get('clients/:clientId/attendances')
  listClientAttendances(
    @Param('clientId', new ParseUUIDPipe()) clientId: string,
    @Query() query: ListWhatsAppAttendancesDto,
  ) {
    return this.attendanceService.listClientAttendances(clientId, query);
  }

  @Get('pending-contacts')
  listPendingContacts(@Query() query: ListWhatsAppPendingContactsDto) {
    return this.whatsAppService.listPendingContacts(query);
  }

  @Get('pending-contacts/summary')
  pendingContactsSummary() {
    return this.whatsAppService.pendingContactsSummary();
  }

  @Get('pending-contacts/:id')
  getPendingContact(@Param('id') id: string) {
    return this.whatsAppService.getPendingContact(id);
  }

  @Post('pending-contacts/:id/approve')
  approvePendingContact(
    @Param('id') id: string,
    @Body() dto: ApproveWhatsAppPendingContactDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.approvePendingContact(id, dto, request.user.id);
  }

  @Post('pending-contacts/:id/ignore')
  ignorePendingContact(@Param('id') id: string, @Body() dto: IgnoreWhatsAppPendingContactDto) {
    return this.whatsAppService.ignorePendingContact(id, dto);
  }

  @Post('pending-contacts/:id/reopen')
  reopenPendingContact(@Param('id') id: string) {
    return this.whatsAppService.reopenPendingContact(id);
  }

  @Get('provider/health')
  providerHealth() {
    return this.whatsAppService.providerHealth();
  }
}

@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('payment-intents')
export class PaymentIntentWhatsAppController {
  constructor(@Inject(WhatsAppService) private readonly whatsAppService: WhatsAppService) {}

  @Get(':id/whatsapp-preview')
  previewPixWhatsApp(
    @Param('id') id: string,
    @Query('conversationId', new ParseUUIDPipe()) conversationId: string,
  ) {
    return this.whatsAppService.previewPixPaymentIntentForConversation(id, conversationId);
  }

  @Post(':id/send-whatsapp')
  sendPixWhatsApp(
    @Param('id') id: string,
    @Body() dto: SendPaymentIntentWhatsAppDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.sendPixPaymentIntent(id, request.user.id, dto);
  }

  @Post(':id/whatsapp-dispatches/:dispatchId/resolve')
  resolvePixWhatsAppDispatch(
    @Param('id') id: string,
    @Param('dispatchId', new ParseUUIDPipe()) dispatchId: string,
    @Body() dto: ResolvePixWhatsAppDispatchDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.resolveConversationPixDispatch(
      id,
      dispatchId,
      request.user.id,
      dto,
    );
  }

  @Post(':id/whatsapp-dispatches/:dispatchId/authorize-resend')
  authorizePixWhatsAppResend(
    @Param('id') id: string,
    @Param('dispatchId', new ParseUUIDPipe()) dispatchId: string,
    @Body() dto: AuthorizePixWhatsAppResendDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.whatsAppService.authorizeConversationPixResend(
      id,
      dispatchId,
      request.user.id,
      dto,
    );
  }
}

@Controller('whatsapp/webhook')
export class WhatsAppWebhookController {
  constructor(
    @Inject(WhatsAppService) private readonly whatsAppService: WhatsAppService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  @Post('kirago')
  receiveKiragoWebhook(
    @Body() payload: unknown,
    @Headers('x-kirago-webhook-token') headerToken: string | undefined,
    @Query('kirago_webhook_token') queryToken: string | undefined,
  ) {
    validateKiragoWebhookToken(
      headerToken ?? queryToken,
      this.config.getOrThrow<string>('KIRAGO_WEBHOOK_TOKEN'),
    );
    return this.whatsAppService.receiveWebhook(payload);
  }
}
