import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { AdminGuard } from '../auth/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ListWhatsAppGroupsDto, WhatsAppGroupDetailDto } from './dto/list-whatsapp-groups.dto';
import { WhatsAppGroupsService } from './whatsapp-groups.service';
import { WhatsAppGroupMessagesService } from './whatsapp-group-messages.service';
import { WhatsAppGroupsRealtimeService } from './whatsapp-groups-realtime.service';
import {
  ListWhatsAppGroupMessagesDto,
  MarkWhatsAppGroupReadDto,
  SendWhatsAppGroupMessageDto,
  UpdateWhatsAppGroupRetentionDto,
  WhatsAppGroupMediaQueryDto,
} from './dto/whatsapp-group-messages.dto';
import { WhatsAppGroupSendService } from './whatsapp-group-send.service';
import { WhatsAppGroupAdminService } from './whatsapp-group-admin.service';
import {
  CreateWhatsAppGroupDto,
  LeaveWhatsAppGroupDto,
  UpdateWhatsAppGroupDescriptionDto,
  UpdateWhatsAppGroupNameDto,
  UpdateWhatsAppGroupParticipantsDto,
  UpdateWhatsAppGroupPhotoDto,
  WhatsAppGroupAdminOperationConnectionDto,
} from './dto/whatsapp-group-admin.dto';
import { UpdateWhatsAppGroupConnectionScopeDto } from './dto/update-whatsapp-group-connection-scope.dto';
import { WhatsAppGroupConnectionScopeService } from './whatsapp-group-connection-scope.service';

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('whatsapp-groups')
export class WhatsAppGroupsController {
  constructor(
    @Inject(WhatsAppGroupsService) private readonly service: WhatsAppGroupsService,
    @Inject(WhatsAppGroupMessagesService) private readonly messages: WhatsAppGroupMessagesService,
    @Inject(WhatsAppGroupsRealtimeService) private readonly realtime: WhatsAppGroupsRealtimeService,
    @Inject(WhatsAppGroupSendService) private readonly sendService: WhatsAppGroupSendService,
    @Inject(WhatsAppGroupAdminService) private readonly adminService: WhatsAppGroupAdminService,
    @Inject(WhatsAppGroupConnectionScopeService)
    private readonly connectionScope: WhatsAppGroupConnectionScopeService,
  ) {}

  @Get('capabilities')
  capabilities() {
    return this.service.capabilities();
  }

  @Get('connections')
  connections() {
    return this.service.connections();
  }

  @Patch('connections/:connectionId/scope')
  updateConnectionScope(
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Body() dto: UpdateWhatsAppGroupConnectionScopeDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.connectionScope.update(connectionId, dto, request.user.id);
  }

  @Get()
  list(@Query() query: ListWhatsAppGroupsDto) {
    return this.service.list(query);
  }

  @Get('events')
  async events(
    @Query() query: WhatsAppGroupAdminOperationConnectionDto,
    @Req() request: AuthenticatedRequest,
    @Res() response: Response,
  ) {
    await this.realtime.subscribe(request, response, request.user, query.connectionId);
  }

  @Post('admin/groups')
  createGroup(@Body() dto: CreateWhatsAppGroupDto, @Req() request: AuthenticatedRequest) {
    return this.adminService.create(dto, request.user.id);
  }

  @Get('admin/operations/:operationId')
  adminOperation(
    @Param('operationId') operationId: string,
    @Query() query: WhatsAppGroupAdminOperationConnectionDto,
  ) {
    return this.adminService.operation(query.connectionId, operationId);
  }

  @Post('admin/operations/:operationId/reconcile')
  reconcileAdminOperation(
    @Param('operationId') operationId: string,
    @Body() dto: WhatsAppGroupAdminOperationConnectionDto,
  ) {
    return this.adminService.reconcile(dto.connectionId, operationId);
  }

  @Post(':groupJid/admin/participants')
  updateParticipants(
    @Param('groupJid') groupJid: string,
    @Body() dto: UpdateWhatsAppGroupParticipantsDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.adminService.participants(groupJid, dto, request.user.id);
  }

  @Post(':groupJid/admin/name')
  updateName(
    @Param('groupJid') groupJid: string,
    @Body() dto: UpdateWhatsAppGroupNameDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.adminService.name(groupJid, dto, request.user.id);
  }

  @Post(':groupJid/admin/photo')
  updatePhoto(
    @Param('groupJid') groupJid: string,
    @Body() dto: UpdateWhatsAppGroupPhotoDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.adminService.photo(groupJid, dto, request.user.id);
  }

  @Post(':groupJid/admin/description')
  updateDescription(
    @Param('groupJid') groupJid: string,
    @Body() dto: UpdateWhatsAppGroupDescriptionDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.adminService.description(groupJid, dto, request.user.id);
  }

  @Post(':groupJid/admin/leave')
  leaveGroup(
    @Param('groupJid') groupJid: string,
    @Body() dto: LeaveWhatsAppGroupDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.adminService.leave(groupJid, dto, request.user.id);
  }

  @Get(':groupJid/messages')
  messagesList(
    @Param('groupJid') groupJid: string,
    @Query() query: ListWhatsAppGroupMessagesDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.messages.list(
      query.connectionId,
      groupJid,
      query.cursor,
      query.limit,
      request.user.id,
    );
  }

  @Patch(':groupJid/retention')
  retention(@Param('groupJid') groupJid: string, @Body() dto: UpdateWhatsAppGroupRetentionDto) {
    return this.messages.updateRetention(
      dto.connectionId,
      groupJid,
      dto.policy,
      dto.fullHistoryQuotaMessages,
      dto.mediaRetentionEnabled,
    );
  }

  @Post(':groupJid/read')
  read(
    @Param('groupJid') groupJid: string,
    @Body() dto: MarkWhatsAppGroupReadDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.messages.markRead(dto.connectionId, groupJid, request.user.id, dto.messageId);
  }

  @Post(':groupJid/messages')
  send(@Param('groupJid') groupJid: string, @Body() dto: SendWhatsAppGroupMessageDto) {
    return this.sendService.send(groupJid, dto);
  }

  @Get(':groupJid/messages/:messageId/media')
  async media(
    @Param('groupJid') groupJid: string,
    @Param('messageId') messageId: string,
    @Query() query: WhatsAppGroupMediaQueryDto,
    @Res() response: Response,
  ) {
    const media = await this.sendService.media(query.connectionId, groupJid, messageId);
    response.setHeader('Content-Type', media.mimeType);
    response.setHeader('Content-Length', String(media.buffer.length));
    response.setHeader('Content-Disposition', 'inline');
    response.setHeader('Cache-Control', 'private, max-age=60');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.send(media.buffer);
  }

  @Get(':groupJid/avatar')
  avatar(@Param('groupJid') groupJid: string) {
    return this.service.avatarCapability(groupJid);
  }

  @Get(':groupJid')
  detail(@Param('groupJid') groupJid: string, @Query() query: WhatsAppGroupDetailDto) {
    return this.service.detail(query.connectionId, groupJid, query.refresh);
  }
}
