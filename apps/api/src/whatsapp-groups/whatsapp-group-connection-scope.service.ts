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
    if (!(await this.isAuthorized(connectionId))) {
      throw new ForbiddenException('Grupos nao autorizados para esta conexao WhatsApp.');
    }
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

    if (result.changed) this.events.emit({ connectionId, authorized: input.authorized });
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
}
