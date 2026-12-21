import { Controller, Get, Inject, Param, Query, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../auth/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ListWhatsAppGroupsDto, WhatsAppGroupDetailDto } from './dto/list-whatsapp-groups.dto';
import { WhatsAppGroupsService } from './whatsapp-groups.service';

@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('whatsapp-groups')
export class WhatsAppGroupsController {
  constructor(@Inject(WhatsAppGroupsService) private readonly service: WhatsAppGroupsService) {}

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

  @Get(':groupJid/avatar')
  avatar(@Param('groupJid') groupJid: string) {
    return this.service.avatarCapability(groupJid);
  }

  @Get(':groupJid')
  detail(@Param('groupJid') groupJid: string, @Query() query: WhatsAppGroupDetailDto) {
    return this.service.detail(query.connectionId, groupJid, query.refresh);
  }
}
