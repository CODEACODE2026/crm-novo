import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, WhatsAppConnectionStatus, WhatsAppProvider } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { TokenEncryptionService } from '../whatsapp/security/token-encryption.service';
import type { KiragoGroup } from './kirago-groups.contracts';
import { KiragoGroupsClient } from './kirago-groups.client';
import { WhatsAppGroupRoleFilter } from './dto/list-whatsapp-groups.dto';
import {
  WhatsAppGroupConnectionScopeService,
  type WhatsAppGroupAuthorizationLease,
} from './whatsapp-group-connection-scope.service';
import { WhatsAppGroupScopeEventsService } from './whatsapp-group-scope-events.service';
import { WhatsAppGroupIdentityResolverService } from './whatsapp-group-identity-resolver.service';

export type WhatsAppGroupSelfRole = 'OWNER' | 'SUPERADMIN' | 'ADMIN' | 'MEMBER' | 'UNKNOWN';

type ConnectionRecord = {
  id: string;
  name: string;
  phone: string | null;
  providerUserId: string | null;
  providerTokenEncrypted: string;
};

export type WhatsAppGroupView = {
  jid: string;
  name: string;
  ownerJid: string | null;
  topic: string | null;
  participants: Array<{
    jid: string;
    displayName: string | null;
    identityStatus: 'LOCAL_EXACT' | 'UNRESOLVED';
    isAdmin: boolean;
    isSuperAdmin: boolean;
  }>;
  participantCount: number;
  selfRole: WhatsAppGroupSelfRole;
  identityMatched: boolean;
  isAnnounce: boolean;
  isEphemeral: boolean;
  isLocked: boolean;
  disappearingTimer: number | null;
  groupCreated: number | string | null;
  nameSetAt: number | string | null;
  participantVersionId: string | null;
  announceVersionId: string | null;
};

type OperationContext = {
  lease: WhatsAppGroupAuthorizationLease;
  generation: number;
};

type CacheEntry = {
  expiresAt: number;
  groups: WhatsAppGroupView[];
  validityKey: string;
};

@Injectable()
export class WhatsAppGroupsService implements OnModuleInit, OnModuleDestroy {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly generations = new Map<string, number>();
  private unsubscribeScope: (() => void) | null = null;

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TokenEncryptionService) private readonly encryption: TokenEncryptionService,
    @Inject(KiragoGroupsClient) private readonly kirago: KiragoGroupsClient,
    @Inject(WhatsAppGroupConnectionScopeService)
    private readonly connectionScope: WhatsAppGroupConnectionScopeService,
    @Inject(WhatsAppGroupScopeEventsService)
    private readonly scopeEvents: WhatsAppGroupScopeEventsService,
    @Inject(WhatsAppGroupIdentityResolverService)
    private readonly identityResolver: WhatsAppGroupIdentityResolverService,
  ) {}

  onModuleInit() {
    this.unsubscribeScope = this.scopeEvents.subscribe((event) => {
      this.invalidateConnection(event.connectionId);
    });
  }

  onModuleDestroy() {
    this.unsubscribeScope?.();
  }

  capabilities() {
    const text = this.flag('WHATSAPP_GROUPS_SEND_TEXT_ENABLED');
    const media = this.flag('WHATSAPP_GROUPS_SEND_MEDIA_ENABLED');
    const sticker = this.flag('WHATSAPP_GROUPS_SEND_STICKER_ENABLED');
    const downloads = this.flag('WHATSAPP_GROUPS_MEDIA_DOWNLOAD_ENABLED');
    return {
      enabled: this.enabled(),
      readOnly: !(text || media || sticker),
      receptionEnabled: this.config.get<string>('WHATSAPP_GROUPS_RECEIVE_ENABLED') === 'true',
      persistenceEnabled: this.config.get<string>('WHATSAPP_GROUPS_PERSISTENCE_ENABLED') === 'true',
      cleanupEnabled: this.config.get<string>('WHATSAPP_GROUPS_CLEANUP_ENABLED') === 'true',
      persistence: 'CONFIGURABLE',
      synchronization: 'ON_DEMAND',
      avatar: { enabled: false, reason: 'UNVERIFIED_SUCCESS_ENVELOPE' },
      retentionPolicies: ['REALTIME_ONLY', 'HOURS_24', 'DAYS_7', 'DAYS_30', 'FULL_OPT_IN'],
      messaging: {
        text: { enabled: text, reason: text ? null : 'DISABLED_UNVERIFIED_GROUP_SUPPORT' },
        image: { enabled: media, reason: media ? null : 'DISABLED_UNVERIFIED_GROUP_SUPPORT' },
        audio: { enabled: media, reason: media ? null : 'DISABLED_UNVERIFIED_GROUP_SUPPORT' },
        video: { enabled: media, reason: media ? null : 'DISABLED_UNVERIFIED_GROUP_SUPPORT' },
        document: { enabled: media, reason: media ? null : 'DISABLED_UNVERIFIED_GROUP_SUPPORT' },
        sticker: { enabled: sticker, reason: sticker ? null : 'DISABLED_BY_DEFAULT' },
        replies: { text, sticker, media: false },
      },
      mediaOnDemand: {
        enabled: downloads,
        reason: downloads ? null : 'DISABLED_BY_DEFAULT',
        transientCache: true,
      },
      administration: {
        create: this.flag('WHATSAPP_GROUPS_ADMIN_CREATE_ENABLED'),
        participants: this.flag('WHATSAPP_GROUPS_ADMIN_PARTICIPANTS_ENABLED'),
        edit: this.flag('WHATSAPP_GROUPS_ADMIN_EDIT_ENABLED'),
        leave: this.flag('WHATSAPP_GROUPS_ADMIN_LEAVE_ENABLED'),
      },
    } as const;
  }

  async authorizeMessaging(connectionId: string, groupJid: string) {
    const { instanceToken, group } = await this.groupAuthorization(connectionId, groupJid);
    if (group.isAnnounce && !['OWNER', 'SUPERADMIN', 'ADMIN'].includes(group.selfRole)) {
      throw new ForbiddenException('Somente administradores podem enviar neste grupo de anuncios.');
    }
    return { instanceToken, group };
  }

  async authorizeConnection(connectionId: string) {
    this.assertEnabled();
    const context = await this.beginOperation(connectionId);
    const connection = await this.connection(connectionId);
    await this.assertOperationCurrent(context);
    return {
      instanceToken: this.encryption.decrypt(connection.providerTokenEncrypted),
      connection,
    };
  }

  async authorizeAdministration(connectionId: string, groupJid: string, allowMember = false) {
    const authorization = await this.groupAuthorization(connectionId, groupJid);
    if (!allowMember && !['OWNER', 'SUPERADMIN', 'ADMIN'].includes(authorization.group.selfRole)) {
      throw new ForbiddenException('Somente administradores confirmados podem alterar o grupo.');
    }
    return authorization;
  }

  private async groupAuthorization(connectionId: string, groupJid: string) {
    this.assertEnabled();
    const context = await this.beginOperation(connectionId);
    this.assertGroupJid(groupJid);
    const connection = await this.connection(connectionId);
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);
    const [groupEnvelope, identityEnvelope] = await Promise.all([
      this.kirago.info(instanceToken, groupJid),
      this.kirago.identity(instanceToken),
    ]);
    if (!groupEnvelope?.success || !groupEnvelope.data || groupEnvelope.data.JID !== groupJid) {
      throw new NotFoundException('Grupo ativo nao confirmado na conexao selecionada.');
    }
    const identities = await this.identityResolver.resolve(
      connection,
      instanceToken,
      identityEnvelope.data,
      this.validityKey(context),
    );
    const group = this.toView(groupEnvelope.data, identities);
    if (!group.identityMatched) {
      throw new ForbiddenException('Identidade da conexao nao confirmada como participante.');
    }
    await this.assertOperationCurrent(context);
    return { instanceToken, group };
  }

  async refreshAfterAdministration(connectionId: string, groupJid?: string) {
    this.cache.delete(connectionId);
    const context = await this.beginOperation(connectionId);
    const groups = await this.groupsForConnection(connectionId, true, context);
    return groupJid ? (groups.find((group) => group.jid === groupJid) ?? null) : groups;
  }

  async connections() {
    this.assertEnabled();
    const connections = await this.prisma.whatsAppConnection.findMany({
      where: {
        provider: WhatsAppProvider.KIRAGO,
        status: WhatsAppConnectionStatus.CONNECTED,
        connected: true,
        loggedIn: true,
        groupsAuthorized: true,
      },
      select: { id: true, name: true, phone: true },
      orderBy: { name: 'asc' },
    });
    return { items: connections };
  }

  async list(input: {
    connectionId: string;
    search?: string;
    role?: WhatsAppGroupRoleFilter;
    refresh?: boolean;
  }) {
    this.assertEnabled();
    const context = await this.beginOperation(input.connectionId);
    const groups = await this.groupsForConnection(
      input.connectionId,
      Boolean(input.refresh),
      context,
    );
    const search = input.search?.trim().toLocaleLowerCase('pt-BR');
    const role = input.role ?? WhatsAppGroupRoleFilter.ALL;
    const filtered = groups.filter((group) => {
      const matchesSearch =
        !search ||
        group.name.toLocaleLowerCase('pt-BR').includes(search) ||
        group.jid.toLocaleLowerCase('pt-BR').includes(search) ||
        group.topic?.toLocaleLowerCase('pt-BR').includes(search);
      if (!matchesSearch) return false;
      if (role === WhatsAppGroupRoleFilter.ADMINISTERED) {
        return ['OWNER', 'SUPERADMIN', 'ADMIN'].includes(group.selfRole);
      }
      if (role === WhatsAppGroupRoleFilter.PARTICIPATING) return group.selfRole === 'MEMBER';
      if (role === WhatsAppGroupRoleFilter.UNKNOWN) return group.selfRole === 'UNKNOWN';
      return true;
    });
    await this.assertOperationCurrent(context);
    return { items: filtered, total: filtered.length, synchronizedAt: new Date().toISOString() };
  }

  async detail(connectionId: string, groupJid: string, refresh = false) {
    this.assertEnabled();
    const context = await this.beginOperation(connectionId);
    this.assertGroupJid(groupJid);
    const cached = !refresh
      ? this.getCached(connectionId, context)?.find((group) => group.jid === groupJid)
      : undefined;
    if (cached) {
      await this.assertOperationCurrent(context);
      return cached;
    }

    const connection = await this.connection(connectionId);
    const token = this.encryption.decrypt(connection.providerTokenEncrypted);
    const [groupEnvelope, identityEnvelope] = await Promise.all([
      this.kirago.info(token, groupJid),
      this.kirago.identity(token),
    ]);
    if (!groupEnvelope?.success || !groupEnvelope.data) {
      throw new ServiceUnavailableException('Kirago nao retornou detalhes validos do grupo.');
    }
    const identities = await this.identityResolver.resolve(
      connection,
      token,
      identityEnvelope.data,
      this.validityKey(context),
    );
    const [group] = await this.decorateParticipantNames(connectionId, [
      this.toView(groupEnvelope.data, identities),
    ]);
    await this.assertOperationCurrent(context);
    return group!;
  }

  avatarCapability(groupJid: string) {
    this.assertEnabled();
    this.assertGroupJid(groupJid);
    return {
      available: false,
      fallback: true,
      reason: 'UNVERIFIED_SUCCESS_ENVELOPE',
    } as const;
  }

  private async groupsForConnection(
    connectionId: string,
    refresh: boolean,
    context: OperationContext,
  ) {
    if (!refresh) {
      const cached = this.getCached(connectionId, context);
      if (cached) return cached;
    }
    const connection = await this.connection(connectionId);
    const token = this.encryption.decrypt(connection.providerTokenEncrypted);
    const [groupsEnvelope, identityEnvelope] = await Promise.all([
      this.kirago.list(token),
      this.kirago.identity(token),
    ]);
    if (!groupsEnvelope?.success || !Array.isArray(groupsEnvelope.data?.Groups)) {
      throw new ServiceUnavailableException('Kirago nao retornou uma lista de grupos valida.');
    }
    const identities = await this.identityResolver.resolve(
      connection,
      token,
      identityEnvelope.data,
      this.validityKey(context),
    );
    const groups = groupsEnvelope.data.Groups.filter((group) => this.validGroup(group)).map(
      (group) => this.toView(group, identities),
    );
    await this.assertOperationCurrent(context);
    if (this.config.get<string>('WHATSAPP_GROUPS_PERSISTENCE_ENABLED') === 'true') {
      await this.persistMetadata(connectionId, groups, context.lease);
    }
    const decorated = await this.decorateParticipantNames(connectionId, groups);
    await this.assertOperationCurrent(context);
    this.setCached(connectionId, decorated, context);
    return decorated;
  }

  private async persistMetadata(
    connectionId: string,
    groups: WhatsAppGroupView[],
    lease: WhatsAppGroupAuthorizationLease,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const [lockedConnection] = await tx.$queryRaw<
        Array<{
          id: string;
          groupsAuthorized: boolean;
          groupsAuthorizationVersion: number;
          provider: string;
          providerUserId: string | null;
          providerInstanceName: string | null;
          providerTokenEncrypted: string;
          phone: string | null;
        }>
      >(Prisma.sql`
        SELECT
          "id",
          "groupsAuthorized",
          "groupsAuthorizationVersion",
          "provider"::text AS "provider",
          "providerUserId",
          "providerInstanceName",
          "providerTokenEncrypted",
          "phone"
        FROM "whatsapp_connections"
        WHERE "id" = ${connectionId}::uuid
        FOR UPDATE
      `);
      this.connectionScope.assertRecordCurrent(lease, lockedConnection ?? null);
      for (const group of groups) {
        const stored = await tx.whatsAppGroup.upsert({
          where: {
            whatsAppConnectionId_jid: { whatsAppConnectionId: connectionId, jid: group.jid },
          },
          create: {
            whatsAppConnectionId: connectionId,
            jid: group.jid,
            name: group.name,
            ownerJid: group.ownerJid,
            topic: group.topic,
          },
          update: { name: group.name, ownerJid: group.ownerJid, topic: group.topic },
          select: { id: true },
        });
        for (const participant of group.participants) {
          await tx.whatsAppGroupMembership.upsert({
            where: {
              groupId_participantJid: { groupId: stored.id, participantJid: participant.jid },
            },
            create: {
              groupId: stored.id,
              participantJid: participant.jid,
              isAdmin: participant.isAdmin,
              isSuperAdmin: participant.isSuperAdmin,
            },
            update: { isAdmin: participant.isAdmin, isSuperAdmin: participant.isSuperAdmin },
          });
        }
        await tx.whatsAppGroupMembership.deleteMany({
          where: {
            groupId: stored.id,
            ...(group.participants.length
              ? { participantJid: { notIn: group.participants.map((item) => item.jid) } }
              : {}),
          },
        });
      }
    });
  }

  private async connection(id: string): Promise<ConnectionRecord> {
    const connection = await this.prisma.whatsAppConnection.findFirst({
      where: {
        id,
        provider: WhatsAppProvider.KIRAGO,
        status: WhatsAppConnectionStatus.CONNECTED,
        connected: true,
        loggedIn: true,
      },
      select: {
        id: true,
        name: true,
        phone: true,
        providerUserId: true,
        providerTokenEncrypted: true,
      },
    });
    if (!connection) throw new NotFoundException('Conexao WhatsApp ativa nao encontrada.');
    return connection;
  }

  private toView(group: KiragoGroup, identities: Set<string>): WhatsAppGroupView {
    const participants = (group.Participants ?? [])
      .filter(
        (participant) => typeof participant?.JID === 'string' && participant.JID.includes('@'),
      )
      .map((participant) => ({
        jid: participant.JID,
        displayName: null,
        identityStatus: 'UNRESOLVED' as const,
        isAdmin: participant.IsAdmin === true,
        isSuperAdmin: participant.IsSuperAdmin === true,
      }));
    const ownerMatch = group.OwnerJID && identities.has(group.OwnerJID.toLowerCase());
    const self = participants.find((participant) => identities.has(participant.jid.toLowerCase()));
    const selfRole: WhatsAppGroupSelfRole = ownerMatch
      ? 'OWNER'
      : self?.isSuperAdmin
        ? 'SUPERADMIN'
        : self?.isAdmin
          ? 'ADMIN'
          : self
            ? 'MEMBER'
            : 'UNKNOWN';
    return {
      jid: group.JID,
      name: group.Name?.trim() || group.JID,
      ownerJid: group.OwnerJID ?? null,
      topic: group.Topic?.trim() || null,
      participants,
      participantCount: participants.length,
      selfRole,
      identityMatched: selfRole !== 'UNKNOWN',
      isAnnounce: group.IsAnnounce === true,
      isEphemeral: group.IsEphemeral === true,
      isLocked: group.IsLocked === true,
      disappearingTimer:
        typeof group.DisappearingTimer === 'number' ? group.DisappearingTimer : null,
      groupCreated: group.GroupCreated ?? null,
      nameSetAt: group.NameSetAt ?? null,
      participantVersionId: group.ParticipantVersionID ?? null,
      announceVersionId: group.AnnounceVersionID ?? null,
    };
  }

  private async decorateParticipantNames(connectionId: string, groups: WhatsAppGroupView[]) {
    if (!groups.length) return groups;
    const stored = await this.prisma.whatsAppGroup.findMany({
      where: { whatsAppConnectionId: connectionId, jid: { in: groups.map((group) => group.jid) } },
      select: {
        jid: true,
        memberships: {
          where: { displayName: { not: null } },
          select: { participantJid: true, displayName: true },
        },
      },
    });
    const names = new Map(
      stored.flatMap((group) =>
        group.memberships
          .filter((membership) => membership.displayName?.trim())
          .map(
            (membership) =>
              [
                `${group.jid}\u0000${membership.participantJid.toLowerCase()}`,
                membership.displayName!.trim(),
              ] as const,
          ),
      ),
    );
    return groups.map((group) => ({
      ...group,
      participants: group.participants.map((participant) => {
        const displayName = names.get(`${group.jid}\u0000${participant.jid.toLowerCase()}`) ?? null;
        return {
          ...participant,
          displayName,
          identityStatus: displayName ? ('LOCAL_EXACT' as const) : ('UNRESOLVED' as const),
        };
      }),
    }));
  }

  private validGroup(group: KiragoGroup) {
    return typeof group?.JID === 'string' && group.JID.endsWith('@g.us');
  }

  private assertGroupJid(jid: string) {
    if (!jid.endsWith('@g.us') || jid.length > 160) throw new NotFoundException('Grupo invalido.');
  }

  private enabled() {
    return this.config.get<string>('WHATSAPP_GROUPS_ENABLED') === 'true';
  }

  private flag(key: string) {
    return this.config.get<string>(key) === 'true';
  }

  private assertEnabled() {
    if (!this.enabled()) throw new NotFoundException('Modulo Grupos WhatsApp desabilitado.');
  }

  private getCached(connectionId: string, context: OperationContext) {
    const entry = this.cache.get(connectionId);
    if (
      !entry ||
      entry.expiresAt <= Date.now() ||
      entry.validityKey !== this.validityKey(context)
    ) {
      this.cache.delete(connectionId);
      return undefined;
    }
    return entry.groups;
  }

  private setCached(connectionId: string, groups: WhatsAppGroupView[], context: OperationContext) {
    if (this.generation(connectionId) !== context.generation) return;
    if (!this.cache.has(connectionId) && this.cache.size >= 32) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    const ttl = Number(this.config.get<string>('WHATSAPP_GROUPS_CACHE_TTL_SECONDS') ?? '30');
    this.cache.set(connectionId, {
      expiresAt: Date.now() + ttl * 1_000,
      groups,
      validityKey: this.validityKey(context),
    });
  }

  private async beginOperation(connectionId: string): Promise<OperationContext> {
    const lease = await this.connectionScope.captureAuthorized(connectionId);
    return { lease, generation: this.generation(connectionId) };
  }

  private async assertOperationCurrent(context: OperationContext) {
    if (this.generation(context.lease.connectionId) !== context.generation) {
      throw new ForbiddenException('Autorizacao de grupos mudou durante a operacao.');
    }
    await this.connectionScope.assertCurrent(context.lease);
    if (this.generation(context.lease.connectionId) !== context.generation) {
      throw new ForbiddenException('Autorizacao de grupos mudou durante a operacao.');
    }
  }

  private invalidateConnection(connectionId: string) {
    this.generations.set(connectionId, this.generation(connectionId) + 1);
    this.cache.delete(connectionId);
    this.identityResolver.invalidate(connectionId);
  }

  private generation(connectionId: string) {
    return this.generations.get(connectionId) ?? 0;
  }

  private validityKey(context: OperationContext) {
    return `${context.lease.authorizationVersion}:${context.lease.identityHash}`;
  }
}
