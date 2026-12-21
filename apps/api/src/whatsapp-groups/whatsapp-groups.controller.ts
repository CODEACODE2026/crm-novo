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

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('whatsapp-groups')
export class WhatsAppGroupsController {
  constructor(
    @Inject(WhatsAppGroupsService) private readonly service: WhatsAppGroupsService,
    @Inject(WhatsAppGroupMessagesService) private readonly messages: WhatsAppGroupMessagesService,
    @Inject(WhatsAppGroupsRealtimeService) private readonly realtime: WhatsAppGroupsRealtimeService,
    @Inject(WhatsAppGroupSendService) private readonly sendService: WhatsAppGroupSendService,
  ) {}

  @Get('capabilities')
  capabilities() {
    return this.service.capabilities();
  }

  @Get('connections')
  connections() {
    return this.service.connections();
  }

  @Get()
  list(@Query() query: ListWhatsAppGroupsDto) {
    return this.service.list(query);
  }

  @Get('events')
  events(@Req() request: AuthenticatedRequest, @Res() response: Response) {
    this.realtime.subscribe(request, response, request.user);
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
