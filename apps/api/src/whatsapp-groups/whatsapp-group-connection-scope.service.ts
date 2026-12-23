import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../common/prisma/prisma.service';
import { WhatsAppGroupScopeEventsService } from './whatsapp-group-scope-events.service';

export type WhatsAppGroupAuthorizationLease = {
  connectionId: string;
  authorizationVersion: number;
  identityHash: string;
};

type RuntimeScopeRecord = {
  id: string;
  groupsAuthorized: boolean;
  groupsAuthorizationVersion: number;
  provider: string;
  providerUserId: string | null;
  providerInstanceName: string | null;
  providerTokenEncrypted: string;
  phone: string | null;
};

@Injectable()
export class WhatsAppGroupConnectionScopeService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(WhatsAppGroupScopeEventsService)
    private readonly events: WhatsAppGroupScopeEventsService,
  ) {}

  async isAuthorized(connectionId: string) {
    const connection = await this.prisma.whatsAppConnection.findUnique({
      where: { id: connectionId },
      select: { groupsAuthorized: true },
    });
    return connection?.groupsAuthorized === true;
  }

  async assertAuthorized(connectionId: string) {
    await this.captureAuthorized(connectionId);
  }

  async captureAuthorized(connectionId: string): Promise<WhatsAppGroupAuthorizationLease> {
    const connection = await this.prisma.whatsAppConnection.findUnique({
      where: { id: connectionId },
      select: {
        id: true,
        groupsAuthorized: true,
        groupsAuthorizationVersion: true,
        provider: true,
        providerUserId: true,
        providerInstanceName: true,
        providerTokenEncrypted: true,
        phone: true,
      },
    });
    return this.leaseFromRecord(connectionId, connection);
  }

  async assertCurrent(lease: WhatsAppGroupAuthorizationLease) {
    const connection = await this.prisma.whatsAppConnection.findUnique({
      where: { id: lease.connectionId },
      select: {
        id: true,
        groupsAuthorized: true,
        groupsAuthorizationVersion: true,
        provider: true,
        providerUserId: true,
        providerInstanceName: true,
        providerTokenEncrypted: true,
        phone: true,
      },
    });
    this.assertRecordCurrent(lease, connection);
  }

  assertRecordCurrent(
    lease: WhatsAppGroupAuthorizationLease,
    connection: RuntimeScopeRecord | null,
  ) {
    const current = this.leaseFromRecord(lease.connectionId, connection);
    if (
      current.authorizationVersion !== lease.authorizationVersion ||
      current.identityHash !== lease.identityHash
    ) {
      throw new ForbiddenException(
        'Autorizacao ou identidade da conexao mudou durante a operacao de grupos.',
      );
    }
  }

  private leaseFromRecord(connectionId: string, connection: RuntimeScopeRecord | null) {
    if (!connection?.groupsAuthorized) {
      throw new ForbiddenException('Grupos nao autorizados para esta conexao WhatsApp.');
    }
    return {
      connectionId,
      authorizationVersion: connection.groupsAuthorizationVersion,
      identityHash: this.runtimeIdentityHash(connection),
    };
  }

  async update(
    connectionId: string,
    input: { authorized: boolean; requestId: string; expectedVersion: number },
    actorUserId: string,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const priorAudit = await tx.whatsAppGroupConnectionScopeAudit.findUnique({
        where: {
          whatsAppConnectionId_requestId: {
            whatsAppConnectionId: connectionId,
            requestId: input.requestId,
          },
        },
      });
      if (priorAudit) {
        if (priorAudit.nextAuthorized !== input.authorized) {
          throw new ConflictException('requestId ja usado para outra autorizacao.');
        }
        return {
          connectionId,
          groupsAuthorized: priorAudit.nextAuthorized,
          groupsAuthorizationVersion: priorAudit.nextVersion,
          changed: false,
          replayed: true,
        };
      }

      const connection = await tx.whatsAppConnection.findUnique({ where: { id: connectionId } });
      if (!connection) throw new NotFoundException('Conexao WhatsApp nao encontrada.');
      if (connection.groupsAuthorizationVersion !== input.expectedVersion) {
        throw new ConflictException(
          'Autorizacao alterada por outra operacao; recarregue a conexao.',
        );
      }
      if (connection.groupsAuthorized === input.authorized) {
        return {
          connectionId,
          groupsAuthorized: connection.groupsAuthorized,
          groupsAuthorizationVersion: connection.groupsAuthorizationVersion,
          changed: false,
          replayed: false,
        };
      }

      const nextVersion = connection.groupsAuthorizationVersion + 1;
      const updated = await tx.whatsAppConnection.updateMany({
        where: {
          id: connectionId,
          groupsAuthorizationVersion: input.expectedVersion,
          groupsAuthorized: connection.groupsAuthorized,
        },
        data: {
          groupsAuthorized: input.authorized,
          groupsAuthorizationVersion: nextVersion,
          groupsAuthorizedAt: input.authorized ? new Date() : null,
          groupsAuthorizedByUserId: actorUserId,
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException(
          'Autorizacao alterada por outra operacao; recarregue a conexao.',
        );
      }
      await tx.whatsAppGroupConnectionScopeAudit.create({
        data: {
          whatsAppConnectionId: connectionId,
          actorUserId,
          requestId: input.requestId,
          action: input.authorized ? 'ENABLED' : 'DISABLED',
          previousAuthorized: connection.groupsAuthorized,
          nextAuthorized: input.authorized,
          previousVersion: connection.groupsAuthorizationVersion,
          nextVersion,
          connectionIdentityHash: this.identityHash(connection),
        },
      });
      return {
        connectionId,
        groupsAuthorized: input.authorized,
        groupsAuthorizationVersion: nextVersion,
        changed: true,
        replayed: false,
      };
    });

    if (result.changed) {
      this.events.emit({
        connectionId,
        authorized: input.authorized,
        authorizationVersion: result.groupsAuthorizationVersion,
      });
    }
    return result;
  }

  private identityHash(connection: {
    id: string;
    provider: string;
    providerUserId: string | null;
    providerInstanceName: string | null;
  }) {
    return createHash('sha256')
      .update(
        [
          connection.id,
          connection.provider,
          connection.providerUserId ?? '',
          connection.providerInstanceName ?? '',
        ].join('\u001f'),
      )
      .digest('hex');
  }

  private runtimeIdentityHash(connection: {
    id: string;
    provider: string;
    providerUserId: string | null;
    providerInstanceName: string | null;
    providerTokenEncrypted: string;
    phone: string | null;
  }) {
    return createHash('sha256')
      .update(
        [
          connection.id,
          connection.provider,
          connection.providerUserId ?? '',
          connection.providerInstanceName ?? '',
          connection.providerTokenEncrypted,
          connection.phone ?? '',
        ].join('\u001f'),
      )
      .digest('hex');
  }
}
