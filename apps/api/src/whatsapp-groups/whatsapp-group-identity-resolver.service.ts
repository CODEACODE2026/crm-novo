import { Inject, Injectable } from '@nestjs/common';
import { KiragoInstanceClient } from '../whatsapp/kirago/kirago-instance.client';
import type { KiragoGroupIdentityData } from './kirago-groups.contracts';

type ConnectionIdentity = {
  id: string;
  phone: string | null;
  providerUserId: string | null;
};

type CacheEntry = {
  expiresAt: number;
  jid: string | null;
  lid: string | null;
};

type InFlightEntry = {
  generation: number;
  promise: Promise<CacheEntry>;
};

const identityCacheTtlMs = 5 * 60 * 1000;
const identityCacheMaxEntries = 32;

@Injectable()
export class WhatsAppGroupIdentityResolverService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();
  private readonly generations = new Map<string, number>();

  constructor(@Inject(KiragoInstanceClient) private readonly kirago: KiragoInstanceClient) {}

  async resolve(
    connection: ConnectionIdentity,
    instanceToken: string,
    identity?: KiragoGroupIdentityData,
    validityKey = 'legacy',
  ) {
    const generation = this.generation(connection.id);
    const expectedPhones = this.expectedPhones(connection, identity);
    // Conflicting PN evidence invalidates the complete resolution, including a reported LID.
    if (expectedPhones.size > 1) return new Set<string>();
    const candidates = this.baseCandidates(connection, identity, expectedPhones);
    if ([...candidates].some((candidate) => candidate.endsWith('@lid'))) return candidates;

    if (expectedPhones.size !== 1) return candidates;
    const [phone] = expectedPhones;
    if (!phone) return candidates;

    const resolved = await this.resolvePhone(
      connection.id,
      instanceToken,
      phone,
      validityKey,
      generation,
    );
    if (this.generation(connection.id) !== generation) return candidates;
    if (!resolved.jid || !resolved.lid) return candidates;

    const resolvedPhone = this.phoneFromJid(resolved.jid);
    if (!resolvedPhone || !expectedPhones.has(resolvedPhone)) return candidates;

    candidates.add(resolved.jid);
    candidates.add(resolved.lid);
    return candidates;
  }

  invalidate(connectionId: string) {
    this.generations.set(connectionId, this.generation(connectionId) + 1);
    const prefix = `${connectionId}:`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) this.inFlight.delete(key);
    }
  }

  private baseCandidates(
    connection: ConnectionIdentity,
    identity: KiragoGroupIdentityData | undefined,
    expectedPhones: Set<string>,
  ) {
    const candidates = new Set<string>();
    for (const value of [identity?.jid, identity?.JID, identity?.lid, identity?.LID]) {
      const jid = this.normalizedJid(value);
      if (jid) candidates.add(jid);
    }
    for (const phone of expectedPhones) {
      candidates.add(`${phone}@s.whatsapp.net`);
    }
    const providerUserId = this.normalizedJid(connection.providerUserId);
    if (providerUserId) candidates.add(providerUserId);
    return candidates;
  }

  private expectedPhones(connection: ConnectionIdentity, identity?: KiragoGroupIdentityData) {
    const phones = new Set<string>();
    for (const value of [
      connection.phone,
      identity?.phone,
      identity?.Phone,
      identity?.jid,
      identity?.JID,
      connection.providerUserId,
    ]) {
      const phone = this.phoneValue(value);
      if (phone) phones.add(phone);
    }
    return phones;
  }

  private async resolvePhone(
    connectionId: string,
    instanceToken: string,
    phone: string,
    validityKey: string,
    generation: number,
  ) {
    const cacheKey = `${connectionId}:${validityKey}:${phone}`;
    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > now) return cached;
    if (cached) this.cache.delete(cacheKey);

    const current = this.inFlight.get(cacheKey);
    if (current?.generation === generation) return current.promise;

    const lookup = this.kirago
      .userLid(instanceToken, phone)
      .then((response) => {
        const jid = this.normalizedProviderJid(
          response.success === true ? (response.data?.jid ?? response.data?.JID) : null,
        );
        const lid = this.normalizedLid(
          response.success === true ? (response.data?.lid ?? response.data?.LID) : null,
        );
        return { expiresAt: Date.now() + identityCacheTtlMs, jid, lid };
      })
      .catch(() => ({ expiresAt: Date.now() + identityCacheTtlMs, jid: null, lid: null }))
      .then((entry) => {
        if (this.generation(connectionId) !== generation) return entry;
        this.prune();
        this.cache.set(cacheKey, entry);
        if (this.cache.size > identityCacheMaxEntries) {
          const oldest = this.cache.keys().next().value;
          if (oldest) this.cache.delete(oldest);
        }
        return entry;
      })
      .finally(() => {
        if (this.inFlight.get(cacheKey) === operation) this.inFlight.delete(cacheKey);
      });

    const operation: InFlightEntry = { generation, promise: lookup };
    this.inFlight.set(cacheKey, operation);
    return lookup;
  }

  private generation(connectionId: string) {
    return this.generations.get(connectionId) ?? 0;
  }

  private prune() {
    const now = Date.now();
    for (const [key, value] of this.cache) {
      if (value.expiresAt <= now) this.cache.delete(key);
    }
  }

  private normalizedProviderJid(value: unknown) {
    const jid = this.normalizedJid(value);
    return jid?.endsWith('@s.whatsapp.net') ? jid : null;
  }

  private normalizedLid(value: unknown) {
    const jid = this.normalizedJid(value);
    return jid?.endsWith('@lid') ? jid : null;
  }

  private normalizedJid(value: unknown) {
    if (typeof value !== 'string') return null;
    const jid = value.trim().toLowerCase();
    return jid.includes('@') && jid.length <= 160 ? jid : null;
  }

  private phoneFromJid(value: string) {
    return value.endsWith('@s.whatsapp.net') ? this.phoneValue(value.slice(0, -15)) : null;
  }

  private phoneValue(value: unknown) {
    if (typeof value !== 'string') return null;
    const [local, domain] = value.trim().toLowerCase().split('@', 2);
    if (domain && domain !== 's.whatsapp.net') return null;
    const digits = local?.replace(/\D/g, '') ?? '';
    return digits.length >= 8 && digits.length <= 20 ? digits : null;
  }
}
