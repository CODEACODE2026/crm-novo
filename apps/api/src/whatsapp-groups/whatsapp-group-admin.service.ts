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
import { Prisma, type WhatsAppGroupAdminOperation } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { KiragoProviderError } from '../whatsapp/kirago/kirago-provider.error';
import {
  CreateWhatsAppGroupDto,
  LeaveWhatsAppGroupDto,
  UpdateWhatsAppGroupDescriptionDto,
  UpdateWhatsAppGroupNameDto,
  UpdateWhatsAppGroupParticipantsDto,
  UpdateWhatsAppGroupPhotoDto,
} from './dto/whatsapp-group-admin.dto';
import { KiragoGroupsClient } from './kirago-groups.client';
import type {
  KiragoGroup,
  KiragoGroupMutationData,
  KiragoGroupsEnvelope,
} from './kirago-groups.contracts';
import { WhatsAppGroupsService, type WhatsAppGroupView } from './whatsapp-groups.service';

type OperationKind =
  | 'CREATE'
  | 'PARTICIPANTS_ADD'
  | 'PARTICIPANTS_REMOVE'
  | 'PARTICIPANTS_PROMOTE'
  | 'PARTICIPANTS_DEMOTE'
  | 'NAME'
  | 'PHOTO'
  | 'DESCRIPTION'
  | 'LEAVE';

@Injectable()
export class WhatsAppGroupAdminService {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(WhatsAppGroupsService) private readonly groups: WhatsAppGroupsService,
    @Inject(KiragoGroupsClient) private readonly kirago: KiragoGroupsClient,
  ) {}

  async create(input: CreateWhatsAppGroupDto, actorUserId: string) {
    this.assertFlag('WHATSAPP_GROUPS_ADMIN_CREATE_ENABLED');
    const name = this.requiredText(input.name, 100, 'Nome');
    const phones = this.phones(input.participants);
    const authorization = await this.groups.authorizeConnection(input.connectionId);
    return this.execute({
      connectionId: input.connectionId,
      requestId: input.requestId,
      groupJid: null,
      group: null,
      actorUserId,
      operation: 'CREATE',
      scopeKey: `${input.connectionId}:CREATE`,
      canonical: { name, phones },
      stateValue: name,
      targets: phones,
      dispatch: () => this.kirago.create(authorization.instanceToken, name, phones),
      validate: (response) =>
        response.code === 200 && response.success === true && this.validCreatedGroup(response.data),
      resultJid: (response) => response.data?.JID ?? null,
    });
  }

  async participants(
    groupJid: string,
    input: UpdateWhatsAppGroupParticipantsDto,
    actorUserId: string,
  ) {
    this.assertFlag('WHATSAPP_GROUPS_ADMIN_PARTICIPANTS_ENABLED');
    if (['remove', 'demote'].includes(input.action) && input.confirmed !== true) {
      throw new BadRequestException('Confirmacao explicita obrigatoria para esta operacao.');
    }
    const phones = this.phones(input.phones);
    const authorization = await this.groups.authorizeAdministration(input.connectionId, groupJid);
    this.assertParticipantTransition(authorization.group, phones, input.action);
    return this.executeExisting({
      connectionId: input.connectionId,
      requestId: input.requestId,
      groupJid,
      groupView: authorization.group,
      actorUserId,
      operation: `PARTICIPANTS_${input.action.toUpperCase()}` as Exclude<OperationKind, 'CREATE'>,
      canonical: { action: input.action, phones },
      targets: phones,
      dispatch: () =>
        this.kirago.updateParticipants(authorization.instanceToken, groupJid, phones, input.action),
    });
  }

  async name(groupJid: string, input: UpdateWhatsAppGroupNameDto, actorUserId: string) {
    this.assertFlag('WHATSAPP_GROUPS_ADMIN_EDIT_ENABLED');
    const name = this.requiredText(input.name, 100, 'Nome');
    const authorization = await this.groups.authorizeAdministration(input.connectionId, groupJid);
    return this.executeExisting({
      connectionId: input.connectionId,
      requestId: input.requestId,
      groupJid,
      groupView: authorization.group,
      actorUserId,
      operation: 'NAME',
      canonical: { name },
      stateValue: name,
      targets: [],
      dispatch: () => this.kirago.updateName(authorization.instanceToken, groupJid, name),
    });
  }

  async description(
    groupJid: string,
    input: UpdateWhatsAppGroupDescriptionDto,
    actorUserId: string,
  ) {
    this.assertFlag('WHATSAPP_GROUPS_ADMIN_EDIT_ENABLED');
    const description = input.description.trim().slice(0, 2048);
    const authorization = await this.groups.authorizeAdministration(input.connectionId, groupJid);
    return this.executeExisting({
      connectionId: input.connectionId,
      requestId: input.requestId,
      groupJid,
      groupView: authorization.group,
      actorUserId,
      operation: 'DESCRIPTION',
      canonical: { description },
      stateValue: description,
      targets: [],
      dispatch: () =>
        this.kirago.updateDescription(authorization.instanceToken, groupJid, description),
    });
  }

  async photo(groupJid: string, input: UpdateWhatsAppGroupPhotoDto, actorUserId: string) {
    this.assertFlag('WHATSAPP_GROUPS_ADMIN_EDIT_ENABLED');
    if (
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(input.image) ||
      input.image.length > 7_000_000
    ) {
      throw new BadRequestException('Foto deve ser data URI JPEG valida e limitada a 5 MB.');
    }
    const authorization = await this.groups.authorizeAdministration(input.connectionId, groupJid);
    return this.executeExisting({
      connectionId: input.connectionId,
      requestId: input.requestId,
      groupJid,
      groupView: authorization.group,
      actorUserId,
      operation: 'PHOTO',
      canonical: { imageHash: this.hash(input.image) },
      targets: [],
      dispatch: () => this.kirago.updatePhoto(authorization.instanceToken, groupJid, input.image),
      validate: (response) =>
        response.code === 200 && response.success === true && Boolean(response.data?.PictureID),
    });
  }

  async leave(groupJid: string, input: LeaveWhatsAppGroupDto, actorUserId: string) {
    this.assertFlag('WHATSAPP_GROUPS_ADMIN_LEAVE_ENABLED');
    if (input.confirmed !== true)
      throw new BadRequestException('Confirmacao explicita obrigatoria para sair.');
    const authorization = await this.groups.authorizeAdministration(
      input.connectionId,
      groupJid,
      true,
    );
    return this.executeExisting({
      connectionId: input.connectionId,
      requestId: input.requestId,
      groupJid,
      groupView: authorization.group,
      actorUserId,
      operation: 'LEAVE',
      canonical: { groupJid },
      targets: [],
      dispatch: () => this.kirago.leave(authorization.instanceToken, groupJid),
      refreshExpectedAbsent: true,
    });
  }

  async operation(connectionId: string, operationId: string) {
    await this.groups.authorizeConnection(connectionId);
    const result = await this.prisma.whatsAppGroupAdminOperation.findFirst({
      where: { id: operationId, whatsAppConnectionId: connectionId },
    });
    if (!result) throw new NotFoundException('Operacao administrativa nao encontrada.');
    return this.present(result);
  }

  async reconcile(connectionId: string, operationId: string) {
    await this.groups.authorizeConnection(connectionId);
    const operation = await this.prisma.whatsAppGroupAdminOperation.findFirst({
      where: { id: operationId, whatsAppConnectionId: connectionId },
    });
    if (!operation) throw new NotFoundException('Operacao administrativa nao encontrada.');
    if (!['PENDING', 'UNCERTAIN'].includes(operation.status)) {
      return { operation: this.present(operation), stateMatched: operation.status === 'CONFIRMED' };
    }
    if (operation.operation === 'PHOTO') {
      const checked = await this.markChecked(operation.id, false);
      return {
        operation: this.present(checked),
        stateMatched: false,
        reason: 'PHOTO_STATE_UNVERIFIABLE',
      };
    }
    const groups = (await this.groups.refreshAfterAdministration(
      connectionId,
    )) as WhatsAppGroupView[];
    const group = operation.groupJid
      ? groups.find((candidate) => candidate.jid === operation.groupJid)
      : operation.operation === 'CREATE'
        ? groups.find((candidate) => {
            const candidateDigests = new Set(
              candidate.participants.map((participant) =>
                this.hash(participant.jid.replace(/@s\.whatsapp\.net$/, '')),
              ),
            );
            const targets = Array.isArray(operation.targetDigests)
              ? operation.targetDigests.filter(
                  (value): value is string => typeof value === 'string',
                )
              : [];
            return (
              this.hash(candidate.name) === operation.stateValueDigest &&
              targets.every((digest) => candidateDigests.has(digest))
            );
          })
        : undefined;
    const targetDigests = new Set(
      Array.isArray(operation.targetDigests)
        ? operation.targetDigests.filter((value): value is string => typeof value === 'string')
        : [],
    );
    const participantState = new Map(
      (group?.participants ?? []).map((participant) => [
        this.hash(participant.jid.replace(/@s\.whatsapp\.net$/, '')),
        participant,
      ]),
    );
    let matched = operation.operation === 'CREATE' ? Boolean(group) : false;
    if (operation.operation === 'LEAVE') matched = !group || !group.identityMatched;
    if (operation.operation === 'NAME' && group) {
      matched = this.hash(group.name) === operation.stateValueDigest;
    }
    if (operation.operation === 'DESCRIPTION' && group) {
      matched = this.hash(group.topic ?? '') === operation.stateValueDigest;
    }
    if (operation.operation === 'PARTICIPANTS_ADD') {
      matched = [...targetDigests].every((digest) => participantState.has(digest));
    }
    if (operation.operation === 'PARTICIPANTS_REMOVE') {
      matched = [...targetDigests].every((digest) => !participantState.has(digest));
    }
    if (operation.operation === 'PARTICIPANTS_PROMOTE') {
      matched = [...targetDigests].every(
        (digest) => participantState.get(digest)?.isAdmin === true,
      );
    }
    if (operation.operation === 'PARTICIPANTS_DEMOTE') {
      matched = [...targetDigests].every(
        (digest) => participantState.get(digest)?.isAdmin === false,
      );
    }
    const checked = await this.markChecked(operation.id, matched);
    return { operation: this.present(checked), group: group ?? null, stateMatched: matched };
  }

  private executeExisting(input: {
    connectionId: string;
    requestId: string;
    groupJid: string;
    groupView: WhatsAppGroupView;
    actorUserId: string;
    operation: Exclude<OperationKind, 'CREATE'>;
    canonical: unknown;
    targets: string[];
    stateValue?: string;
    dispatch: () => Promise<KiragoGroupsEnvelope<KiragoGroupMutationData>>;
    validate?: (response: KiragoGroupsEnvelope<KiragoGroupMutationData>) => boolean;
    refreshExpectedAbsent?: boolean;
  }) {
    return this.ensureStoredGroup(input.connectionId, input.groupView).then((group) =>
      this.execute({
        ...input,
        group,
        scopeKey: `${input.connectionId}:${input.groupJid}:${input.operation.startsWith('PARTICIPANTS_') ? 'PARTICIPANTS' : input.operation}`,
        validate: input.validate ?? ((response) => this.validDetails(response)),
      }),
    );
  }

  private async execute<TResponse>(input: {
    connectionId: string;
    requestId: string;
    groupJid: string | null;
    group: { id: string } | null;
    actorUserId: string;
    operation: OperationKind;
    scopeKey: string;
    canonical: unknown;
    targets: string[];
    dispatch: () => Promise<TResponse>;
    validate: (response: TResponse) => boolean;
    stateValue?: string;
    resultJid?: (response: TResponse) => string | null;
    refreshExpectedAbsent?: boolean;
  }) {
    const fingerprint = this.hash(JSON.stringify(input.canonical));
    const existing = await this.prisma.whatsAppGroupAdminOperation.findUnique({
      where: {
        whatsAppConnectionId_requestId: {
          whatsAppConnectionId: input.connectionId,
          requestId: input.requestId,
        },
      },
    });
    if (existing) {
      if (existing.payloadFingerprint !== fingerprint)
        throw new ConflictException('Request ID ja utilizado com outro conteudo.');
      return { operation: this.present(existing), deduplicated: true, repeated: false };
    }
    let operation;
    try {
      operation = await this.prisma.whatsAppGroupAdminOperation.create({
        data: {
          id: randomUUID(),
          whatsAppConnectionId: input.connectionId,
          groupId: input.group?.id ?? null,
          groupJid: input.groupJid,
          requestId: input.requestId,
          scopeKey: input.scopeKey,
          operation: input.operation,
          payloadFingerprint: fingerprint,
          stateValueDigest: input.stateValue === undefined ? null : this.hash(input.stateValue),
          targetDigests: input.targets.map((target) => this.hash(target)),
          targetCount: input.targets.length,
          status: 'PENDING',
          actorUserId: input.actorUserId,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.prisma.whatsAppGroupAdminOperation.findUnique({
          where: {
            whatsAppConnectionId_requestId: {
              whatsAppConnectionId: input.connectionId,
              requestId: input.requestId,
            },
          },
        });
        if (raced?.payloadFingerprint === fingerprint) {
          return { operation: this.present(raced), deduplicated: true, repeated: false };
        }
        const unresolved = await this.prisma.whatsAppGroupAdminOperation.findFirst({
          where: { scopeKey: input.scopeKey, status: { in: ['PENDING', 'UNCERTAIN'] } },
          orderBy: { createdAt: 'desc' },
        });
        if (unresolved)
          throw new ConflictException({
            code: 'WHATSAPP_GROUP_ADMIN_STATE_CHECK_REQUIRED',
            operation: this.present(unresolved),
            message:
              'Ha operacao pendente ou incerta; consulte o estado antes de tentar novamente.',
          });
      }
      throw error;
    }
    let response: TResponse;
    try {
      response = await input.dispatch();
      if (!input.validate(response))
        throw new KiragoProviderError(
          'WHATSAPP_PROVIDER_ERROR',
          'Envelope administrativo invalido.',
          502,
        );
    } catch (error) {
      const uncertain = this.isUncertain(error);
      const code = error instanceof KiragoProviderError ? error.code : 'WHATSAPP_PROVIDER_ERROR';
      const updated = await this.prisma.whatsAppGroupAdminOperation.update({
        where: { id: operation.id },
        data: {
          status: uncertain ? 'UNCERTAIN' : 'FAILED',
          errorCode: code,
        },
      });
      if (uncertain)
        throw new ServiceUnavailableException({
          code: 'WHATSAPP_GROUP_ADMIN_UNCERTAIN',
          operation: this.present(updated),
          message:
            'Resultado remoto incerto. Consulte o estado; a operacao nao sera repetida automaticamente.',
        });
      throw error;
    }
    const resultGroupJid = input.resultJid?.(response) ?? input.groupJid;
    const updated = await this.prisma.whatsAppGroupAdminOperation.update({
      where: { id: operation.id },
      data: {
        status: 'CONFIRMED',
        confirmedAt: new Date(),
        resultGroupJid,
      },
    });
    const refreshed = await this.groups.refreshAfterAdministration(
      input.connectionId,
      resultGroupJid ?? undefined,
    );
    if (input.refreshExpectedAbsent && refreshed !== null) {
      throw new ServiceUnavailableException({
        code: 'WHATSAPP_GROUP_ADMIN_REFRESH_PENDING',
        operation: this.present(updated),
        message: 'Saida confirmada, mas o estado remoto ainda nao convergiu.',
      });
    }
    return {
      operation: this.present(updated),
      group: refreshed,
      deduplicated: false,
      repeated: false,
    };
  }

  private async ensureStoredGroup(connectionId: string, group: WhatsAppGroupView) {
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

  private markChecked(id: string, matched: boolean) {
    return this.prisma.whatsAppGroupAdminOperation.update({
      where: { id },
      data: {
        lastStateCheckedAt: new Date(),
        stateCheckCount: { increment: 1 },
        ...(matched
          ? { status: 'CONFIRMED' as const, confirmedAt: new Date(), errorCode: null }
          : {}),
      },
    });
  }

  private assertParticipantTransition(group: WhatsAppGroupView, phones: string[], action: string) {
    const targets = new Set(phones.map((phone) => `${phone}@s.whatsapp.net`));
    const participants = new Map(
      group.participants.map((participant) => [participant.jid.toLowerCase(), participant]),
    );
    if (group.ownerJid && targets.has(group.ownerJid.toLowerCase()))
      throw new BadRequestException('O proprietario nao pode ser removido ou rebaixado.');
    if (action !== 'add' && [...targets].some((target) => !participants.has(target)))
      throw new BadRequestException('Participante alvo nao pertence ao grupo confirmado.');
    if (action === 'promote' && [...targets].some((target) => participants.get(target)?.isAdmin))
      throw new BadRequestException('Participante ja e administrador.');
    if (
      action === 'demote' &&
      [...targets].some(
        (target) => !participants.get(target)?.isAdmin || participants.get(target)?.isSuperAdmin,
      )
    )
      throw new BadRequestException('Rebaixamento nao permitido para o alvo informado.');
  }

  private phones(values: string[]) {
    const phones = values.map((value) =>
      value
        .trim()
        .toLowerCase()
        .replace(/@s\.whatsapp\.net$/, '')
        .replace(/\D/g, ''),
    );
    if (phones.some((phone) => !/^\d{8,15}$/.test(phone)) || new Set(phones).size !== phones.length)
      throw new BadRequestException('Telefones devem ser validos e unicos.');
    return phones.sort();
  }
  private requiredText(value: string, max: number, label: string) {
    const text = value.trim();
    if (!text || text.length > max) throw new BadRequestException(`${label} invalido.`);
    return text;
  }
  private validCreatedGroup(value: unknown): value is KiragoGroup {
    const group = value as { JID?: unknown; Name?: unknown };
    return (
      typeof group?.JID === 'string' &&
      group.JID.endsWith('@g.us') &&
      typeof group.Name === 'string'
    );
  }
  private validDetails(response: KiragoGroupsEnvelope<KiragoGroupMutationData>) {
    return (
      response?.code === 200 && response?.success === true && response?.data?.Details !== undefined
    );
  }
  private isUncertain(error: unknown) {
    return (
      error instanceof KiragoProviderError &&
      (['KIRAGO_TIMEOUT', 'KIRAGO_UNAVAILABLE', 'KIRAGO_RATE_LIMITED'].includes(error.code) ||
        error.httpStatus >= 500)
    );
  }
  private assertFlag(key: string) {
    if (this.config.get<string>(key) !== 'true')
      throw new NotFoundException('Administracao de grupos desabilitada.');
  }
  private hash(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }
  private present(operation: WhatsAppGroupAdminOperation) {
    return {
      id: operation.id,
      operation: operation.operation,
      status: operation.status,
      errorCode: operation.errorCode,
      groupJid: operation.resultGroupJid ?? operation.groupJid,
      targetCount: operation.targetCount,
      stateCheckCount: operation.stateCheckCount,
      lastStateCheckedAt: operation.lastStateCheckedAt,
      createdAt: operation.createdAt,
      confirmedAt: operation.confirmedAt,
    };
  }
}
