import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import {
  Prisma,
  type WhatsAppGroupMessage,
  WhatsAppGroupMessageType,
  WhatsAppGroupRetentionPolicy,
} from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import type { NormalizedWhatsAppMessage } from '../whatsapp/kirago/kirago-webhook-normalizer';
import { WhatsAppGroupsRealtimeService } from './whatsapp-groups-realtime.service';
import { WhatsAppGroupMediaCacheService } from './whatsapp-group-media-cache.service';
import { WhatsAppGroupConnectionScopeService } from './whatsapp-group-connection-scope.service';
import { WhatsAppGroupScopeEventsService } from './whatsapp-group-scope-events.service';

type MemoryMessage = ReturnType<WhatsAppGroupMessagesService['memoryView']>;
type Cursor = { occurredAt: string; id: string };
const memoryLimitPerGroup = 200;
const memoryGroupLimit = 20;

@Injectable()
export class WhatsAppGroupMessagesService implements OnModuleInit, OnModuleDestroy {
  private readonly memory = new Map<string, MemoryMessage[]>();
  private readonly memoryDedupe = new Map<string, Set<string>>();
  private unsubscribeScope: (() => void) | null = null;

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(WhatsAppGroupsRealtimeService) private readonly realtime: WhatsAppGroupsRealtimeService,
    @Inject(WhatsAppGroupMediaCacheService)
    private readonly mediaCache: WhatsAppGroupMediaCacheService,
    @Inject(WhatsAppGroupConnectionScopeService)
    private readonly connectionScope: WhatsAppGroupConnectionScopeService,
    @Inject(WhatsAppGroupScopeEventsService)
    private readonly scopeEvents: WhatsAppGroupScopeEventsService,
  ) {}

  onModuleInit() {
    this.unsubscribeScope = this.scopeEvents.subscribe((event) => {
      if (!event.authorized) this.purgeConnectionMemory(event.connectionId);
    });
  }

  onModuleDestroy() {
    this.unsubscribeScope?.();
  }

  async receive(normalized: NormalizedWhatsAppMessage) {
    if (!this.receiveEnabled()) return { processed: false, reason: 'group_reception_disabled' };
    if (!normalized.isGroup || !normalized.groupJid)
      return { processed: false, reason: 'invalid_group_identity' };
    if (!this.supportedType(normalized.messageType))
      return { processed: false, reason: 'unsupported_group_message' };
    const connection = await this.findConnection(normalized);
    if (!connection) return { processed: false, reason: 'connection_not_found' };
    if (!(await this.connectionScope.isAuthorized(connection.id)))
      return { processed: false, reason: 'group_connection_not_authorized' };
    const occurredAt = normalized.messageTimestamp ?? normalized.receivedAt;
    const identity = this.eventIdentity(connection.id, normalized, occurredAt);
    const key = this.key(connection.id, normalized.groupJid);

    if (!this.persistenceEnabled()) {
      if (!this.rememberIdentity(key, identity))
        return { processed: true, duplicate: true, storage: 'MEMORY' };
      const message = this.memoryView(
        connection.id,
        normalized.groupJid,
        identity,
        normalized,
        occurredAt,
      );
      this.storeMemory(key, message);
      this.rememberMedia(message.id, connection.id, normalized.groupJid, normalized, null);
      this.realtime.emit({
        type: 'group.message.created',
        groupId: key,
        connectionId: connection.id,
        messageId: message.id,
        direction: message.direction,
        occurredAt: occurredAt.toISOString(),
      });
      return { processed: true, duplicate: false, storage: 'MEMORY' };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const [group] = await tx.$queryRaw<
        Array<{
          id: string;
          retentionPolicy: WhatsAppGroupRetentionPolicy;
          fullHistoryQuotaMessages: number;
          inserted: boolean;
        }>
      >(Prisma.sql`
        INSERT INTO "whatsapp_groups" (id, "whatsAppConnectionId", jid, name, "captureStartedAt", "lastMessageAt", "createdAt", "updatedAt")
        VALUES (${randomUUID()}::uuid, ${connection.id}::uuid, ${normalized.groupJid}, ${normalized.groupJid}, ${occurredAt}, ${occurredAt}, NOW(), NOW())
        ON CONFLICT ("whatsAppConnectionId", jid) DO UPDATE SET
          "lastMessageAt" = GREATEST("whatsapp_groups"."lastMessageAt", EXCLUDED."lastMessageAt"),
          "updatedAt" = NOW()
        RETURNING id, "retentionPolicy", "fullHistoryQuotaMessages", (xmax = 0) AS inserted
      `);
      if (!group) throw new Error('Falha ao resolver grupo para captura.');
      if (group.inserted) {
        await tx.whatsAppGroupHistoryGap.create({
          data: { groupId: group.id, reason: 'CAPTURE_STARTED', endedAt: occurredAt },
        });
      }
      if (normalized.participantJid) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "whatsapp_group_memberships" (id, "groupId", "participantJid", "displayName", "lastSeenAt", "createdAt", "updatedAt")
          VALUES (${randomUUID()}::uuid, ${group.id}::uuid, ${normalized.participantJid}, ${this.limit(normalized.contactName, 255)}, ${occurredAt}, NOW(), NOW())
          ON CONFLICT ("groupId", "participantJid") DO UPDATE SET
            "displayName" = EXCLUDED."displayName", "lastSeenAt" = GREATEST("whatsapp_group_memberships"."lastSeenAt", EXCLUDED."lastSeenAt"), "updatedAt" = NOW()
        `);
      }
      if (normalized.direction === 'OUTGOING' && normalized.messageId) {
        const existingOutbound = await tx.whatsAppGroupMessage.findFirst({
          where: {
            groupId: group.id,
            direction: 'OUTBOUND',
            OR: [
              { providerMessageId: normalized.messageId },
              { sendRequestId: normalized.messageId },
            ],
          },
        });
        if (existingOutbound) {
          const mediaType = existingOutbound.type !== 'TEXT' && existingOutbound.type !== 'UNKNOWN';
          const incomingType = this.dbType(normalized.messageType);
          const updated = await tx.whatsAppGroupMessage.update({
            where: { id: existingOutbound.id },
            data: {
              providerMessageId: normalized.messageId,
              sendStatus: existingOutbound.sendStatus ? 'SENT' : existingOutbound.sendStatus,
              sendErrorCode: existingOutbound.sendStatus ? null : existingOutbound.sendErrorCode,
              ...(mediaType && (incomingType === 'TEXT' || incomingType === 'UNKNOWN')
                ? {}
                : { type: incomingType }),
              ...(existingOutbound.text ? {} : { text: this.limit(normalized.text, 64 * 1024) }),
            },
          });
          return {
            group,
            message: {
              id: updated.id,
              direction: updated.direction,
              expiresAt: updated.expiresAt,
            },
            memory: false,
            duplicate: true,
            reconciled: true,
          };
        }
      }
      if (group.retentionPolicy === 'REALTIME_ONLY')
        return { group, message: null, memory: true, duplicate: false };
      if (group.retentionPolicy === 'FULL') {
        const count = await tx.whatsAppGroupMessage.count({ where: { groupId: group.id } });
        if (count >= group.fullHistoryQuotaMessages)
          return { group, message: null, memory: false, duplicate: false, quotaReached: true };
      }
      const ephemeralExpiresAt = normalized.ephemeralExpirationSeconds
        ? new Date(occurredAt.getTime() + normalized.ephemeralExpirationSeconds * 1000)
        : null;
      const expiresAt = this.expiresAt(group.retentionPolicy, occurredAt, ephemeralExpiresAt);
      const data = this.messageData(
        group.id,
        connection.id,
        identity,
        normalized,
        occurredAt,
        expiresAt,
        ephemeralExpiresAt,
      );
      const id = randomUUID();
      const inserted = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        INSERT INTO "whatsapp_group_messages" (id, "groupId", "whatsAppConnectionId", "providerMessageId", "eventIdentity", "participantJid", "participantName", direction, type, text, "mediaMimeType", "mediaFileName", "mediaSizeBytes", "mediaDurationSeconds", "replyToProviderMessageId", "quotedParticipantJid", "quotedText", "occurredAt", "expiresAt", "ephemeralExpiresAt", "createdAt")
        VALUES (${id}::uuid, ${data.groupId}::uuid, ${data.whatsAppConnectionId}::uuid, ${data.providerMessageId}, ${data.eventIdentity}, ${data.participantJid}, ${data.participantName}, CAST(${data.direction} AS "WhatsAppGroupMessageDirection"), CAST(${data.type} AS "WhatsAppGroupMessageType"), ${data.text}, ${data.mediaMimeType}, ${data.mediaFileName}, ${data.mediaSizeBytes}, ${data.mediaDurationSeconds}, ${data.replyToProviderMessageId}, ${data.quotedParticipantJid}, ${data.quotedText}, ${data.occurredAt}, ${data.expiresAt}, ${data.ephemeralExpiresAt}, NOW())
        ON CONFLICT ("whatsAppConnectionId", "groupId", "eventIdentity") DO NOTHING
        RETURNING id
      `);
      return {
        group,
        message: inserted[0]
          ? { id: inserted[0].id, direction: data.direction, expiresAt: data.expiresAt }
          : null,
        memory: false,
        duplicate: inserted.length === 0,
      };
    });

    if (result.memory) {
      if (!this.rememberIdentity(key, identity))
        return { processed: true, duplicate: true, storage: 'MEMORY' };
      const message = this.memoryView(
        connection.id,
        normalized.groupJid,
        identity,
        normalized,
        occurredAt,
      );
      this.storeMemory(key, message);
      this.rememberMedia(message.id, connection.id, normalized.groupJid, normalized, null);
      this.realtime.emit({
        type: 'group.message.created',
        groupId: result.group.id,
        connectionId: connection.id,
        messageId: message.id,
        direction: message.direction,
        occurredAt: occurredAt.toISOString(),
      });
      return { processed: true, duplicate: false, storage: 'MEMORY' };
    }
    if (result.quotaReached) return { processed: false, reason: 'full_history_quota_reached' };
    if (result.message)
      this.rememberMedia(
        result.message.id,
        connection.id,
        normalized.groupJid,
        normalized,
        result.message.expiresAt,
      );
    if (result.message)
      this.realtime.emit({
        type: 'group.message.created',
        groupId: result.group.id,
        connectionId: connection.id,
        messageId: result.message.id,
        direction: result.message.direction,
        occurredAt: occurredAt.toISOString(),
      });
    return { processed: true, duplicate: result.duplicate, storage: 'POSTGRESQL' };
  }

  async list(
    connectionId: string,
    groupJid: string,
    cursorValue: string | undefined,
    limit: number,
    userId: string,
  ) {
    this.assertReadEnabled();
    await this.connectionScope.assertAuthorized(connectionId);
    const key = this.key(connectionId, groupJid);
    if (!this.persistenceEnabled()) return this.memoryPage(key, cursorValue, limit);
    const group = await this.prisma.whatsAppGroup.findUnique({
      where: { whatsAppConnectionId_jid: { whatsAppConnectionId: connectionId, jid: groupJid } },
      include: {
        historyGaps: { orderBy: { createdAt: 'desc' }, take: 20 },
        readStates: { where: { userId }, take: 1 },
      },
    });
    if (!group)
      return {
        items: [],
        nextCursor: null,
        hasMore: false,
        historyComplete: false,
        gaps: [],
        retention: 'DAYS_7',
        unreadCount: 0,
      };
    if (group.retentionPolicy === 'REALTIME_ONLY')
      return {
        ...this.memoryPage(key, cursorValue, limit),
        historyComplete: false,
        gaps: group.historyGaps,
        retention: group.retentionPolicy,
        unreadCount: 0,
      };
    const cursor = cursorValue ? this.decodeCursor(cursorValue) : null;
    const rows = await this.prisma.whatsAppGroupMessage.findMany({
      where: {
        groupId: group.id,
        ...(cursor
          ? {
              OR: [
                { occurredAt: { lt: new Date(cursor.occurredAt) } },
                { occurredAt: new Date(cursor.occurredAt), id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const selected = rows.slice(0, limit);
    const last = selected.at(-1);
    const readAt = group.readStates[0]?.lastReadAt;
    const unreadCount = await this.prisma.whatsAppGroupMessage.count({
      where: {
        groupId: group.id,
        direction: 'INBOUND',
        ...(readAt ? { occurredAt: { gt: readAt } } : {}),
      },
    });
    return {
      items: selected.map((row) => this.present(row, connectionId, groupJid)),
      nextCursor: hasMore && last ? this.encodeCursor(last.occurredAt, last.id) : null,
      hasMore,
      historyComplete: group.historyComplete,
      gaps: group.historyGaps,
      retention: group.retentionPolicy,
      unreadCount,
    };
  }

  async updateRetention(
    connectionId: string,
    groupJid: string,
    policy: WhatsAppGroupRetentionPolicy,
    quota?: number,
    mediaRetentionEnabled?: boolean,
  ) {
    this.assertReadEnabled();
    await this.connectionScope.assertAuthorized(connectionId);
    if (!this.persistenceEnabled())
      throw new BadRequestException('Persistencia de grupos desabilitada.');
    if (mediaRetentionEnabled)
      throw new BadRequestException(
        'Retencao de midia bloqueada: contrato de recuperacao ainda nao comprovado.',
      );
    const group = await this.prisma.whatsAppGroup.update({
      where: { whatsAppConnectionId_jid: { whatsAppConnectionId: connectionId, jid: groupJid } },
      data: {
        retentionPolicy: policy,
        ...(quota ? { fullHistoryQuotaMessages: quota } : {}),
        mediaRetentionEnabled: false,
      },
    });
    this.realtime.emit({
      type: 'group.retention.updated',
      groupId: group.id,
      connectionId,
      occurredAt: new Date().toISOString(),
    });
    return {
      policy: group.retentionPolicy,
      fullHistoryQuotaMessages: group.fullHistoryQuotaMessages,
      mediaRetentionEnabled: false,
    };
  }

  async markRead(connectionId: string, groupJid: string, userId: string, messageId?: string) {
    this.assertReadEnabled();
    await this.connectionScope.assertAuthorized(connectionId);
    if (!this.persistenceEnabled()) return { updated: false, reason: 'persistence_disabled' };
    const group = await this.prisma.whatsAppGroup.findUnique({
      where: { whatsAppConnectionId_jid: { whatsAppConnectionId: connectionId, jid: groupJid } },
    });
    if (!group) throw new NotFoundException('Grupo nao sincronizado.');
    const state = await this.prisma.whatsAppGroupReadState.upsert({
      where: { groupId_userId: { groupId: group.id, userId } },
      create: {
        groupId: group.id,
        userId,
        lastReadAt: new Date(),
        lastReadMessageId: messageId ?? null,
      },
      update: { lastReadAt: new Date(), lastReadMessageId: messageId ?? null },
    });
    this.realtime.emit({
      type: 'group.read.updated',
      groupId: group.id,
      connectionId,
      occurredAt: state.lastReadAt.toISOString(),
    });
    return { updated: true, lastReadAt: state.lastReadAt };
  }

  async cleanupExpiredBatch(limit = 500) {
    if (
      !this.persistenceEnabled() ||
      this.config.get<string>('WHATSAPP_GROUPS_CLEANUP_ENABLED') !== 'true'
    )
      return 0;
    const safeLimit = Math.max(1, Math.min(limit, 1000));
    const deleted = await this.prisma.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`WITH target AS (SELECT id FROM "whatsapp_group_messages" WHERE "expiresAt" <= NOW() ORDER BY "expiresAt", id FOR UPDATE SKIP LOCKED LIMIT ${safeLimit}) DELETE FROM "whatsapp_group_messages" m USING target WHERE m.id = target.id RETURNING m.id`,
    );
    return deleted.length;
  }

  private messageData(
    groupId: string,
    connectionId: string,
    identity: string,
    n: NormalizedWhatsAppMessage,
    occurredAt: Date,
    expiresAt: Date | null,
    ephemeralExpiresAt: Date | null,
  ) {
    const meta = n.mediaMetadata ?? {};
    const size = this.number(meta.size);
    const seconds = this.number(meta.seconds);
    return {
      groupId,
      whatsAppConnectionId: connectionId,
      providerMessageId: this.limit(n.messageId, 255),
      eventIdentity: identity,
      participantJid: this.limit(n.participantJid, 160),
      participantName: this.limit(n.contactName, 255),
      direction: n.direction === 'INCOMING' ? ('INBOUND' as const) : ('OUTBOUND' as const),
      type: this.dbType(n.messageType),
      text: this.limit(n.text, 64 * 1024),
      mediaMimeType: this.limit(typeof meta.mimetype === 'string' ? meta.mimetype : null, 255),
      mediaFileName: this.limit(
        typeof meta.fileName === 'string' && !meta.fileName.startsWith('data:')
          ? meta.fileName
          : null,
        255,
      ),
      mediaSizeBytes: size === null ? null : BigInt(Math.max(0, Math.trunc(size))),
      mediaDurationSeconds: seconds === null ? null : Math.max(0, Math.trunc(seconds)),
      replyToProviderMessageId: this.limit(n.replyContext?.providerMessageId, 255),
      quotedParticipantJid: this.limit(n.replyContext?.participant, 160),
      quotedText: this.limit(n.replyContext?.quotedText, 4096),
      occurredAt,
      expiresAt,
      ephemeralExpiresAt,
    };
  }

  private memoryView(
    connectionId: string,
    groupJid: string,
    identity: string,
    n: NormalizedWhatsAppMessage,
    occurredAt: Date,
  ) {
    return {
      id: `memory:${identity}`,
      connectionId,
      groupJid,
      providerMessageId: n.messageId,
      participantJid: n.participantJid,
      participantName: n.contactName,
      direction: n.direction === 'INCOMING' ? ('INBOUND' as const) : ('OUTBOUND' as const),
      type: this.dbType(n.messageType),
      text: this.limit(n.text, 16 * 1024),
      media: n.mediaMetadata
        ? {
            kind: n.mediaMetadata.kind,
            mimetype: n.mediaMetadata.mimetype,
            size: n.mediaMetadata.size,
            seconds: n.mediaMetadata.seconds,
            fileName: this.limit(
              typeof n.mediaMetadata.fileName === 'string' ? n.mediaMetadata.fileName : null,
              255,
            ),
          }
        : null,
      reply: n.replyContext
        ? { ...n.replyContext, quotedText: this.limit(n.replyContext.quotedText, 4096) }
        : null,
      occurredAt: occurredAt.toISOString(),
      expiresAt: null,
    };
  }
  private memoryPage(key: string, cursor: string | undefined, limit: number) {
    const all = [...(this.memory.get(key) ?? [])].reverse();
    const offset = cursor ? Number(Buffer.from(cursor, 'base64url').toString('utf8')) : 0;
    if (!Number.isInteger(offset) || offset < 0) throw new BadRequestException('Cursor invalido.');
    const items = all.slice(offset, offset + limit);
    return {
      items,
      nextCursor:
        offset + limit < all.length
          ? Buffer.from(String(offset + limit)).toString('base64url')
          : null,
      hasMore: offset + limit < all.length,
      historyComplete: false,
      gaps: [{ reason: 'CAPTURE_STARTED' }],
      retention: 'REALTIME_ONLY',
      unreadCount: 0,
    };
  }
  private storeMemory(key: string, message: MemoryMessage) {
    if (!this.memory.has(key) && this.memory.size >= memoryGroupLimit) {
      const oldest = this.memory.keys().next().value;
      if (oldest) {
        this.memory.delete(oldest);
        this.memoryDedupe.delete(oldest);
      }
    }
    const items = this.memory.get(key) ?? [];
    items.push(message);
    this.memory.delete(key);
    this.memory.set(key, items.slice(-memoryLimitPerGroup));
  }
  private present(row: WhatsAppGroupMessage, connectionId: string, groupJid: string) {
    return {
      ...row,
      mediaSizeBytes: row.mediaSizeBytes === null ? null : Number(row.mediaSizeBytes),
      mediaAvailable:
        this.isMediaType(row.type) && this.mediaCache.available(row.id, connectionId, groupJid),
    };
  }
  private rememberMedia(
    messageId: string,
    connectionId: string,
    groupJid: string,
    normalized: NormalizedWhatsAppMessage,
    expiresAt: Date | null,
  ) {
    if (!normalized.mediaDownloadMetadata) return;
    const type = this.dbType(normalized.messageType);
    if (!this.isMediaType(type)) return;
    this.mediaCache.rememberReference({
      messageId,
      connectionId,
      groupJid,
      type,
      payload: normalized.mediaDownloadMetadata,
      messageExpiresAt: expiresAt,
    });
  }
  private isMediaType(
    type: WhatsAppGroupMessageType,
  ): type is 'IMAGE' | 'AUDIO' | 'VIDEO' | 'DOCUMENT' | 'STICKER' {
    return ['IMAGE', 'AUDIO', 'VIDEO', 'DOCUMENT', 'STICKER'].includes(type);
  }
  private eventIdentity(connectionId: string, n: NormalizedWhatsAppMessage, occurredAt: Date) {
    return createHash('sha256')
      .update(
        [
          connectionId,
          n.groupJid,
          n.messageId ?? '',
          n.participantJid ?? '',
          n.direction,
          n.messageType,
          occurredAt.toISOString(),
          n.messageId ? '' : (n.text ?? ''),
        ].join('\u001f'),
      )
      .digest('hex');
  }
  private rememberIdentity(key: string, identity: string) {
    const set = this.memoryDedupe.get(key) ?? new Set<string>();
    if (set.has(identity)) return false;
    set.add(identity);
    while (set.size > memoryLimitPerGroup * 2) set.delete(set.values().next().value!);
    this.memoryDedupe.set(key, set);
    return true;
  }
  private async findConnection(n: NormalizedWhatsAppMessage) {
    if (!n.providerUserId && !n.instanceName) return null;
    const matches = await this.prisma.whatsAppConnection.findMany({
      where: {
        provider: 'KIRAGO',
        ...(n.providerUserId ? { providerUserId: n.providerUserId } : {}),
        ...(n.instanceName
          ? { OR: [{ providerInstanceName: n.instanceName }, { name: n.instanceName }] }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 2,
    });
    return matches.length === 1 ? matches[0] : null;
  }
  private expiresAt(policy: WhatsAppGroupRetentionPolicy, at: Date, ephemeral: Date | null) {
    const durations: Partial<Record<WhatsAppGroupRetentionPolicy, number>> = {
      HOURS_24: 86_400_000,
      DAYS_7: 604_800_000,
      DAYS_30: 2_592_000_000,
    };
    const duration = durations[policy];
    const retention = duration ? new Date(at.getTime() + duration) : null;
    if (!ephemeral) return retention;
    return !retention || ephemeral < retention ? ephemeral : retention;
  }
  private dbType(type: string): WhatsAppGroupMessageType {
    if (type === 'text') return 'TEXT';
    if (type === 'image') return 'IMAGE';
    if (type === 'audio') return 'AUDIO';
    if (type === 'video') return 'VIDEO';
    if (type === 'document') return 'DOCUMENT';
    if (type === 'sticker') return 'STICKER';
    return 'UNKNOWN';
  }
  private supportedType(type: string) {
    return ['text', 'image', 'audio', 'video', 'document', 'sticker'].includes(type);
  }
  private limit(value: string | null | undefined, size: number) {
    return value?.slice(0, size) || null;
  }
  private number(value: unknown) {
    const parsed =
      typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    return Number.isFinite(parsed) ? parsed : null;
  }
  private encodeCursor(at: Date, id: string) {
    return Buffer.from(JSON.stringify({ occurredAt: at.toISOString(), id })).toString('base64url');
  }
  private decodeCursor(value: string): Cursor {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
      if (!parsed || typeof parsed !== 'object') throw new Error();
      const record = parsed as Record<string, unknown>;
      if (
        typeof record.id !== 'string' ||
        typeof record.occurredAt !== 'string' ||
        Number.isNaN(new Date(record.occurredAt).getTime())
      )
        throw new Error();
      return { id: record.id, occurredAt: record.occurredAt };
    } catch {
      throw new BadRequestException('Cursor invalido.');
    }
  }
  private key(connectionId: string, jid: string) {
    return `${connectionId}:${jid}`;
  }
  private purgeConnectionMemory(connectionId: string) {
    const prefix = `${connectionId}:`;
    for (const key of this.memory.keys()) if (key.startsWith(prefix)) this.memory.delete(key);
    for (const key of this.memoryDedupe.keys())
      if (key.startsWith(prefix)) this.memoryDedupe.delete(key);
    this.mediaCache.purgeConnection(connectionId);
  }
  private receiveEnabled() {
    return this.config.get<string>('WHATSAPP_GROUPS_RECEIVE_ENABLED') === 'true';
  }
  private persistenceEnabled() {
    return this.config.get<string>('WHATSAPP_GROUPS_PERSISTENCE_ENABLED') === 'true';
  }
  private assertReadEnabled() {
    if (this.config.get<string>('WHATSAPP_GROUPS_ENABLED') !== 'true')
      throw new NotFoundException('Modulo Grupos WhatsApp desabilitado.');
  }
}
