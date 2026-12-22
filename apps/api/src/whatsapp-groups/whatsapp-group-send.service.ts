import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import {
  Prisma,
  type WhatsAppGroup,
  type WhatsAppGroupMessage,
  type WhatsAppGroupMessageType,
} from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { KiragoInstanceClient } from '../whatsapp/kirago/kirago-instance.client';
import { KiragoProviderError } from '../whatsapp/kirago/kirago-provider.error';
import type {
  SendWhatsAppGroupMessageDto,
  WhatsAppGroupSendType,
} from './dto/whatsapp-group-messages.dto';
import {
  WhatsAppGroupMediaCacheService,
  type WhatsAppGroupCachedMediaType,
} from './whatsapp-group-media-cache.service';
import { WhatsAppGroupsRealtimeService } from './whatsapp-groups-realtime.service';
import { WhatsAppGroupsService } from './whatsapp-groups.service';

type PreparedMedia = { buffer: Buffer; dataUrl: string; mimeType: string };

@Injectable()
export class WhatsAppGroupSendService {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(WhatsAppGroupsService) private readonly groups: WhatsAppGroupsService,
    @Inject(KiragoInstanceClient) private readonly kirago: KiragoInstanceClient,
    @Inject(WhatsAppGroupMediaCacheService)
    private readonly mediaCache: WhatsAppGroupMediaCacheService,
    @Inject(WhatsAppGroupsRealtimeService) private readonly realtime: WhatsAppGroupsRealtimeService,
  ) {}

  async send(groupJid: string, input: SendWhatsAppGroupMessageDto) {
    this.assertEnabled(input.type);
    if (!this.persistenceEnabled()) {
      throw new ConflictException('Persistencia de grupos e obrigatoria para envio idempotente.');
    }
    const prepared = this.prepare(input);
    const authorization = await this.groups.authorizeMessaging(input.connectionId, groupJid);
    const group = await this.ensureGroup(input.connectionId, authorization.group);
    const reply = await this.resolveReply(group.id, input.replyToMessageId, input.type);
    const fingerprint = this.fingerprint(input, prepared, reply?.providerMessageId ?? null);
    const existing = await this.prisma.whatsAppGroupMessage.findUnique({
      where: {
        whatsAppConnectionId_groupId_sendRequestId: {
          whatsAppConnectionId: input.connectionId,
          groupId: group.id,
          sendRequestId: input.requestId,
        },
      },
    });
    if (existing) {
      if (existing.sendPayloadFingerprint !== fingerprint) {
        throw new ConflictException('Request ID ja utilizado com outro conteudo.');
      }
      return { message: this.present(existing, groupJid), deduplicated: true, resent: false };
    }

    const occurredAt = new Date();
    const expiresAt = this.expiresAt(group, authorization.group.disappearingTimer, occurredAt);
    let message: WhatsAppGroupMessage;
    try {
      message = await this.prisma.whatsAppGroupMessage.create({
        data: {
          id: randomUUID(),
          groupId: group.id,
          whatsAppConnectionId: input.connectionId,
          providerMessageId: null,
          eventIdentity: createHash('sha256')
            .update(
              `group-send\u001f${input.connectionId}\u001f${group.id}\u001f${input.requestId}`,
            )
            .digest('hex'),
          direction: 'OUTBOUND',
          type: input.type,
          text: this.outboundText(input),
          mediaMimeType: prepared?.mimeType ?? null,
          mediaFileName:
            input.type === 'DOCUMENT' ? input.fileName?.trim().slice(0, 255) || null : null,
          mediaSizeBytes: prepared ? BigInt(prepared.buffer.length) : null,
          mediaDurationSeconds: input.durationSeconds ?? null,
          replyToProviderMessageId: reply?.providerMessageId ?? null,
          quotedParticipantJid: reply?.participantJid ?? null,
          quotedText: reply?.text?.slice(0, 4096) ?? null,
          occurredAt,
          expiresAt,
          ephemeralExpiresAt:
            authorization.group.disappearingTimer && authorization.group.disappearingTimer > 0
              ? new Date(occurredAt.getTime() + authorization.group.disappearingTimer * 1000)
              : null,
          sendRequestId: input.requestId,
          sendPayloadFingerprint: fingerprint,
          sendStatus: 'UNCERTAIN',
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.prisma.whatsAppGroupMessage.findUnique({
          where: {
            whatsAppConnectionId_groupId_sendRequestId: {
              whatsAppConnectionId: input.connectionId,
              groupId: group.id,
              sendRequestId: input.requestId,
            },
          },
        });
        if (raced && raced.sendPayloadFingerprint === fingerprint) {
          return { message: this.present(raced, groupJid), deduplicated: true, resent: false };
        }
      }
      throw error;
    }
    if (prepared) {
      this.mediaCache.rememberBinary({
        messageId: message.id,
        connectionId: input.connectionId,
        groupJid,
        mimeType: prepared.mimeType,
        buffer: prepared.buffer,
        messageExpiresAt: expiresAt,
      });
    }

    try {
      const providerMessageId = await this.dispatch(
        authorization.instanceToken,
        groupJid,
        input,
        prepared,
        reply,
      );
      const updated = await this.prisma.whatsAppGroupMessage.update({
        where: { id: message.id },
        data: { providerMessageId, sendStatus: 'SENT', sendErrorCode: null },
      });
      this.emitUpdated(input.connectionId, group.id, updated.id, updated.occurredAt);
      return { message: this.present(updated, groupJid), deduplicated: false, resent: false };
    } catch (error) {
      const uncertain = this.isUncertain(error);
      const code = error instanceof KiragoProviderError ? error.code : 'WHATSAPP_PROVIDER_ERROR';
      const updated = await this.prisma.whatsAppGroupMessage.update({
        where: { id: message.id },
        data: { sendStatus: uncertain ? 'UNCERTAIN' : 'FAILED', sendErrorCode: code },
      });
      this.emitUpdated(input.connectionId, group.id, updated.id, updated.occurredAt);
      if (uncertain) {
        throw new ServiceUnavailableException({
          code: 'WHATSAPP_GROUP_SEND_UNCERTAIN',
          message: 'Resultado remoto incerto. O envio nao sera repetido automaticamente.',
          messageId: updated.id,
        });
      }
      throw error;
    }
  }

  async media(connectionId: string, groupJid: string, messageId: string) {
    if (!this.flag('WHATSAPP_GROUPS_MEDIA_DOWNLOAD_ENABLED')) {
      throw new NotFoundException('Download de midia de grupos desabilitado.');
    }
    const authorization = await this.groups.authorizeMessaging(connectionId, groupJid);
    const message = await this.prisma.whatsAppGroupMessage.findFirst({
      where: { id: messageId, whatsAppConnectionId: connectionId, group: { jid: groupJid } },
    });
    if (!message || !this.isMediaType(message.type))
      throw new NotFoundException('Midia nao encontrada.');
    const cached = this.mediaCache.binary(message.id, connectionId, groupJid);
    if (cached) return cached;
    const reference = this.mediaCache.reference(message.id, connectionId, groupJid);
    if (!reference) {
      throw new NotFoundException('Metadados privados expiraram; a midia nao pode ser recuperada.');
    }
    const response = await this.download(
      authorization.instanceToken,
      reference.type,
      reference.payload,
    );
    if (response.success !== true || response.code !== 200 || !response.data?.Data) {
      throw new ServiceUnavailableException('Kirago nao retornou a midia solicitada.');
    }
    const mimeType = response.data.Mimetype?.trim() || reference.payload.Mimetype;
    const buffer = this.decodeBase64(response.data.Data, mimeType);
    if (!buffer.length || buffer.length > this.maxFileBytes()) {
      throw new ServiceUnavailableException('Midia retornada excede o limite permitido.');
    }
    if (!this.matchesSha256(buffer, reference.payload.FileSHA256)) {
      throw new ServiceUnavailableException('Integridade da midia retornada nao confirmada.');
    }
    this.mediaCache.rememberBinary({
      messageId: message.id,
      connectionId,
      groupJid,
      mimeType,
      buffer,
      messageExpiresAt: message.expiresAt,
    });
    return { mimeType, buffer };
  }

  private async ensureGroup(
    connectionId: string,
    group: Awaited<ReturnType<WhatsAppGroupsService['detail']>>,
  ) {
    return this.prisma.whatsAppGroup.upsert({
      where: { whatsAppConnectionId_jid: { whatsAppConnectionId: connectionId, jid: group.jid } },
      create: {
        whatsAppConnectionId: connectionId,
        jid: group.jid,
        name: group.name,
        ownerJid: group.ownerJid,
        topic: group.topic,
      },
      update: { name: group.name, ownerJid: group.ownerJid, topic: group.topic },
    });
  }

  private async resolveReply(
    groupId: string,
    messageId: string | undefined,
    type: WhatsAppGroupSendType,
  ) {
    if (!messageId) return null;
    if (!['TEXT', 'STICKER'].includes(type)) {
      throw new BadRequestException(
        'Reply para este tipo de midia nao possui contrato comprovado.',
      );
    }
    const message = await this.prisma.whatsAppGroupMessage.findFirst({
      where: { id: messageId, groupId },
      select: { providerMessageId: true, participantJid: true, text: true },
    });
    if (!message?.providerMessageId) {
      throw new BadRequestException('Mensagem citada nao possui identidade remota confirmada.');
    }
    if (!message.participantJid) {
      throw new BadRequestException('Participante da mensagem citada nao foi confirmado.');
    }
    return message;
  }

  private async dispatch(
    token: string,
    groupJid: string,
    input: SendWhatsAppGroupMessageDto,
    media: PreparedMedia | null,
    reply: {
      providerMessageId: string | null;
      participantJid: string | null;
      text: string | null;
    } | null,
  ) {
    let response;
    if (input.type === 'TEXT') {
      response = await this.kirago.sendText(token, {
        Phone: groupJid,
        Body: input.text!.trim(),
        Id: input.requestId,
        ...(reply
          ? {
              ContextInfo: {
                StanzaId: reply.providerMessageId!,
                Participant: reply.participantJid ?? groupJid,
              },
              ...(reply.text ? { QuotedText: reply.text.slice(0, 4096) } : {}),
            }
          : {}),
      });
    } else if (input.type === 'IMAGE') {
      response = await this.kirago.sendImage(token, {
        Phone: groupJid,
        Image: media!.dataUrl,
        ...(input.text?.trim() ? { Caption: input.text.trim() } : {}),
        Id: input.requestId,
      });
    } else if (input.type === 'AUDIO') {
      response = await this.kirago.sendAudio(token, {
        Phone: groupJid,
        Audio: media!.dataUrl,
        Id: input.requestId,
        PTT: input.ptt === true,
        MimeType: media!.mimeType,
        ...(typeof input.durationSeconds === 'number' ? { Seconds: input.durationSeconds } : {}),
      });
    } else if (input.type === 'VIDEO') {
      response = await this.kirago.sendVideo(token, {
        Phone: groupJid,
        Video: media!.dataUrl,
        ...(input.text?.trim() ? { Caption: input.text.trim() } : {}),
        MimeType: media!.mimeType,
        Id: input.requestId,
      });
    } else if (input.type === 'DOCUMENT') {
      response = await this.kirago.sendDocument(token, {
        Phone: groupJid,
        Document: media!.dataUrl,
        FileName: input.fileName!.trim(),
        Id: input.requestId,
      });
    } else {
      response = await this.kirago.sendSticker(token, {
        Phone: groupJid,
        Sticker: media!.dataUrl,
        ...(reply
          ? {
              ContextInfo: {
                StanzaId: reply.providerMessageId!,
                Participant: reply.participantJid ?? groupJid,
              },
            }
          : {}),
      });
    }
    if (response.success !== true || response.code !== 200) {
      throw new KiragoProviderError(
        'WHATSAPP_SEND_FAILED',
        'Kirago rejeitou o envio ao grupo.',
        response.code,
      );
    }
    const providerMessageId = response.data?.Id?.trim();
    if (input.type === 'STICKER' && !providerMessageId) {
      throw new KiragoProviderError(
        'KIRAGO_UNAVAILABLE',
        'Kirago nao confirmou a identidade da figurinha.',
      );
    }
    return providerMessageId || input.requestId;
  }

  private download(
    token: string,
    type: WhatsAppGroupCachedMediaType,
    payload: Parameters<KiragoInstanceClient['downloadImage']>[1],
  ) {
    if (type === 'IMAGE') return this.kirago.downloadImage(token, payload);
    if (type === 'AUDIO') return this.kirago.downloadAudio(token, payload);
    if (type === 'VIDEO') return this.kirago.downloadVideo(token, payload);
    if (type === 'DOCUMENT') return this.kirago.downloadDocument(token, payload);
    return this.kirago.downloadSticker(token, payload);
  }

  private prepare(input: SendWhatsAppGroupMessageDto): PreparedMedia | null {
    if (input.type === 'TEXT') {
      if (!input.text?.trim()) throw new BadRequestException('Texto obrigatorio.');
      if (input.mediaDataUrl) throw new BadRequestException('Texto nao aceita anexo.');
      return null;
    }
    if (!input.mediaDataUrl || !input.mimeType) throw new BadRequestException('Midia obrigatoria.');
    if (input.type === 'DOCUMENT' && !input.fileName?.trim()) {
      throw new BadRequestException('Nome do documento obrigatorio.');
    }
    const mimeType = input.mimeType.trim().toLowerCase();
    this.assertMime(input.type, mimeType);
    const buffer = this.decodeBase64(input.mediaDataUrl, mimeType);
    if (!buffer.length || buffer.length > this.maxFileBytes()) {
      throw new BadRequestException('Arquivo vazio ou acima do limite configurado.');
    }
    return { buffer, dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`, mimeType };
  }

  private decodeBase64(value: string, expectedMime: string) {
    const dataUrlPrefix = 'data:';
    const base64Marker = ';base64,';
    let encoded = value;

    if (value.startsWith(dataUrlPrefix)) {
      const markerIndex = value.indexOf(base64Marker, dataUrlPrefix.length);
      if (markerIndex < 0) throw new BadRequestException('Base64 invalido.');
      const mimeType = value.slice(dataUrlPrefix.length, markerIndex);
      if (!mimeType || mimeType.toLowerCase() !== expectedMime.toLowerCase()) {
        throw new BadRequestException('MIME do arquivo divergente.');
      }
      encoded = value.slice(markerIndex + base64Marker.length);
    }

    const maximumBytes = this.maxFileBytes();
    const maximumEncodedLength = Math.ceil(maximumBytes / 3) * 4;
    if (!encoded || encoded.length > maximumEncodedLength || encoded.length % 4 !== 0) {
      throw new BadRequestException('Base64 invalido.');
    }

    let padding = 0;
    for (let index = 0; index < encoded.length; index += 1) {
      const code = encoded.charCodeAt(index);
      const base64Character =
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        (code >= 48 && code <= 57) ||
        code === 43 ||
        code === 47;
      if (base64Character && padding === 0) continue;
      if (code === 61 && index >= encoded.length - 2) {
        padding += 1;
        continue;
      }
      throw new BadRequestException('Base64 invalido.');
    }
    if (padding > 2) throw new BadRequestException('Base64 invalido.');

    const decodedLength = (encoded.length / 4) * 3 - padding;
    if (decodedLength <= 0 || decodedLength > maximumBytes) {
      throw new BadRequestException('Base64 invalido.');
    }
    const buffer = Buffer.from(encoded, 'base64');
    if (buffer.length !== decodedLength || buffer.toString('base64') !== encoded) {
      throw new BadRequestException('Base64 invalido.');
    }
    return buffer;
  }

  private assertMime(type: WhatsAppGroupSendType, mime: string) {
    const allowed: Record<WhatsAppGroupSendType, RegExp> = {
      TEXT: /^$/,
      IMAGE: /^image\/(jpeg|png|webp|gif)$/,
      AUDIO: /^audio\/(ogg|webm|mpeg|mp4|wav|aac)$/,
      VIDEO: /^video\/(mp4|webm|quicktime)$/,
      DOCUMENT: /^(application\/[a-z0-9.+-]+|text\/plain|image\/(jpeg|png|webp))$/,
      STICKER: /^image\/webp$/,
    };
    if (!allowed[type].test(mime)) throw new BadRequestException('Tipo MIME nao permitido.');
  }

  private assertEnabled(type: WhatsAppGroupSendType) {
    const key =
      type === 'TEXT'
        ? 'WHATSAPP_GROUPS_SEND_TEXT_ENABLED'
        : type === 'STICKER'
          ? 'WHATSAPP_GROUPS_SEND_STICKER_ENABLED'
          : 'WHATSAPP_GROUPS_SEND_MEDIA_ENABLED';
    if (!this.flag(key)) throw new NotFoundException('Capability de envio desabilitada.');
  }

  private fingerprint(
    input: SendWhatsAppGroupMessageDto,
    media: PreparedMedia | null,
    replyProviderId: string | null,
  ) {
    return createHash('sha256')
      .update(
        JSON.stringify({
          type: input.type,
          text: input.text?.trim() ?? null,
          media: media ? createHash('sha256').update(media.buffer).digest('hex') : null,
          mimeType: media?.mimeType ?? null,
          fileName: input.fileName?.trim() ?? null,
          ptt: input.ptt === true,
          durationSeconds: input.durationSeconds ?? null,
          replyProviderId,
        }),
      )
      .digest('hex');
  }

  private outboundText(input: SendWhatsAppGroupMessageDto) {
    return input.type === 'TEXT' || input.type === 'IMAGE' || input.type === 'VIDEO'
      ? input.text?.trim().slice(0, 65_536) || null
      : null;
  }

  private expiresAt(group: WhatsAppGroup, ephemeralSeconds: number | null, at: Date) {
    const durations: Partial<Record<WhatsAppGroup['retentionPolicy'], number>> = {
      HOURS_24: 86_400_000,
      DAYS_7: 604_800_000,
      DAYS_30: 2_592_000_000,
    };
    const duration = durations[group.retentionPolicy];
    const retention = duration ? new Date(at.getTime() + duration) : null;
    const ephemeral = ephemeralSeconds ? new Date(at.getTime() + ephemeralSeconds * 1000) : null;
    if (!ephemeral) return retention;
    return !retention || ephemeral < retention ? ephemeral : retention;
  }

  private matchesSha256(buffer: Buffer, expected: string) {
    const normalized = this.stripBase64Padding(expected.trim()).toLowerCase();
    const base64 = this.stripBase64Padding(createHash('sha256').update(buffer).digest('base64'));
    const hex = createHash('sha256').update(buffer).digest('hex').toLowerCase();
    return normalized === base64.toLowerCase() || normalized === hex;
  }

  private stripBase64Padding(value: string) {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 61) end -= 1;
    return value.slice(0, end);
  }

  private isUncertain(error: unknown) {
    return (
      error instanceof KiragoProviderError &&
      (['KIRAGO_TIMEOUT', 'KIRAGO_UNAVAILABLE', 'KIRAGO_RATE_LIMITED'].includes(error.code) ||
        error.httpStatus >= 500)
    );
  }

  private isMediaType(type: WhatsAppGroupMessageType): type is WhatsAppGroupCachedMediaType {
    return ['IMAGE', 'AUDIO', 'VIDEO', 'DOCUMENT', 'STICKER'].includes(type);
  }

  private present(message: WhatsAppGroupMessage, groupJid: string) {
    return {
      ...message,
      groupJid,
      mediaSizeBytes: message.mediaSizeBytes === null ? null : Number(message.mediaSizeBytes),
      mediaAvailable: this.mediaCache.available(message.id, message.whatsAppConnectionId, groupJid),
    };
  }

  private emitUpdated(connectionId: string, groupId: string, messageId: string, occurredAt: Date) {
    this.realtime.emit({
      type: 'group.message.updated',
      connectionId,
      groupId,
      messageId,
      occurredAt: occurredAt.toISOString(),
    });
  }

  private maxFileBytes() {
    return Number(this.config.get<string>('WHATSAPP_GROUPS_MEDIA_MAX_FILE_BYTES') ?? '16777216');
  }

  private persistenceEnabled() {
    return this.flag('WHATSAPP_GROUPS_PERSISTENCE_ENABLED');
  }

  private flag(key: string) {
    return this.config.get<string>(key) === 'true';
  }
}
