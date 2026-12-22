import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NormalizedMediaDownloadMetadata } from '../whatsapp/kirago/kirago-webhook-normalizer';

export type WhatsAppGroupCachedMediaType = 'IMAGE' | 'AUDIO' | 'VIDEO' | 'DOCUMENT' | 'STICKER';

type ReferenceEntry = {
  connectionId: string;
  groupJid: string;
  type: WhatsAppGroupCachedMediaType;
  payload: NormalizedMediaDownloadMetadata;
  expiresAt: number;
};

type BinaryEntry = {
  connectionId: string;
  groupJid: string;
  mimeType: string;
  buffer: Buffer;
  expiresAt: number;
};

@Injectable()
export class WhatsAppGroupMediaCacheService {
  private readonly references = new Map<string, ReferenceEntry>();
  private readonly binaries = new Map<string, BinaryEntry>();
  private binaryBytes = 0;

  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  rememberReference(input: {
    messageId: string;
    connectionId: string;
    groupJid: string;
    type: WhatsAppGroupCachedMediaType;
    payload: NormalizedMediaDownloadMetadata;
    messageExpiresAt?: Date | null;
  }) {
    this.purgeExpired();
    if (!this.validReference(input.payload)) return false;
    const expiresAt = this.expiresAt(input.messageExpiresAt);
    this.references.delete(input.messageId);
    this.references.set(input.messageId, {
      connectionId: input.connectionId,
      groupJid: input.groupJid,
      type: input.type,
      payload: { ...input.payload },
      expiresAt,
    });
    this.enforceEntryQuota();
    return true;
  }

  rememberBinary(input: {
    messageId: string;
    connectionId: string;
    groupJid: string;
    mimeType: string;
    buffer: Buffer;
    messageExpiresAt?: Date | null;
  }) {
    this.purgeExpired();
    if (!input.buffer.length || input.buffer.length > this.maxFileBytes()) return false;
    const previous = this.binaries.get(input.messageId);
    if (previous) this.binaryBytes -= previous.buffer.length;
    this.binaries.delete(input.messageId);
    this.binaries.set(input.messageId, {
      connectionId: input.connectionId,
      groupJid: input.groupJid,
      mimeType: input.mimeType.slice(0, 255),
      buffer: Buffer.from(input.buffer),
      expiresAt: this.expiresAt(input.messageExpiresAt),
    });
    this.binaryBytes += input.buffer.length;
    this.enforceBinaryQuota();
    this.enforceEntryQuota();
    return this.binaries.has(input.messageId);
  }

  reference(messageId: string, connectionId: string, groupJid: string) {
    this.purgeExpired();
    const entry = this.references.get(messageId);
    if (!entry || entry.connectionId !== connectionId || entry.groupJid !== groupJid) return null;
    this.references.delete(messageId);
    this.references.set(messageId, entry);
    return { type: entry.type, payload: { ...entry.payload } };
  }

  binary(messageId: string, connectionId: string, groupJid: string) {
    this.purgeExpired();
    const entry = this.binaries.get(messageId);
    if (!entry || entry.connectionId !== connectionId || entry.groupJid !== groupJid) return null;
    this.binaries.delete(messageId);
    this.binaries.set(messageId, entry);
    return { mimeType: entry.mimeType, buffer: Buffer.from(entry.buffer) };
  }

  available(messageId: string, connectionId: string, groupJid: string) {
    this.purgeExpired();
    const binary = this.binaries.get(messageId);
    const reference = this.references.get(messageId);
    return Boolean(
      (binary && binary.connectionId === connectionId && binary.groupJid === groupJid) ||
      (reference && reference.connectionId === connectionId && reference.groupJid === groupJid),
    );
  }

  purgeConnection(connectionId: string) {
    for (const [key, entry] of this.references) {
      if (entry.connectionId === connectionId) this.references.delete(key);
    }
    for (const [key, entry] of this.binaries) {
      if (entry.connectionId === connectionId) this.deleteBinary(key, entry);
    }
  }

  private validReference(payload: NormalizedMediaDownloadMetadata) {
    if (!payload.Url || !payload.MediaKey || !payload.Mimetype || !payload.FileSHA256) return false;
    if (!Number.isSafeInteger(payload.FileLength) || payload.FileLength <= 0) return false;
    if (payload.FileLength > this.maxFileBytes()) return false;
    try {
      const url = new URL(payload.Url);
      return url.protocol === 'https:';
    } catch {
      return false;
    }
  }

  private expiresAt(messageExpiresAt?: Date | null) {
    const configured =
      Date.now() + this.number('WHATSAPP_GROUPS_MEDIA_CACHE_TTL_SECONDS', 300) * 1000;
    return messageExpiresAt ? Math.min(configured, messageExpiresAt.getTime()) : configured;
  }

  private purgeExpired() {
    const now = Date.now();
    for (const [key, entry] of this.references)
      if (entry.expiresAt <= now) this.references.delete(key);
    for (const [key, entry] of this.binaries) {
      if (entry.expiresAt <= now) this.deleteBinary(key, entry);
    }
  }

  private enforceEntryQuota() {
    const maximum = this.number('WHATSAPP_GROUPS_MEDIA_CACHE_MAX_ENTRIES', 500);
    while (this.references.size + this.binaries.size > maximum) {
      const referenceKey = this.references.keys().next().value;
      if (referenceKey) this.references.delete(referenceKey);
      else {
        const binaryKey = this.binaries.keys().next().value;
        if (!binaryKey) break;
        this.deleteBinary(binaryKey, this.binaries.get(binaryKey)!);
      }
    }
  }

  private enforceBinaryQuota() {
    const maximum = this.number('WHATSAPP_GROUPS_MEDIA_CACHE_MAX_BYTES', 67_108_864);
    while (this.binaryBytes > maximum) {
      const key = this.binaries.keys().next().value;
      if (!key) break;
      this.deleteBinary(key, this.binaries.get(key)!);
    }
  }

  private deleteBinary(key: string, entry: BinaryEntry) {
    this.binaries.delete(key);
    this.binaryBytes = Math.max(0, this.binaryBytes - entry.buffer.length);
  }

  private maxFileBytes() {
    return this.number('WHATSAPP_GROUPS_MEDIA_MAX_FILE_BYTES', 16_777_216);
  }

  private number(key: string, fallback: number) {
    const value = Number(this.config.get<string>(key) ?? String(fallback));
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
  }
}
