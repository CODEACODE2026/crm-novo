import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MessageDispatch,
  MessageDispatchOrigin,
  Prisma,
  ReceivableStatus,
  WhatsAppConversation,
  WhatsAppConversationLabelColor,
  WhatsAppConversationMessageType,
  WhatsAppInboundMessageType,
  WhatsAppConnection,
  WhatsAppConnectionStatus,
  WhatsAppMessage,
  WhatsAppMessageReaction,
} from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { PrismaService } from '../common/prisma/prisma.service';
import { comparePhoneIdentities, normalizePhone } from '../common/phone/phone-normalizer';
import {
  resolveWhatsAppOutboundPhone,
  type WhatsAppOutboundOperation,
} from '../common/phone/whatsapp-outbound-phone';
import { FinanceService } from '../finance/finance.service';
import { PlansService } from '../plans/plans.service';
import { ReferralsService } from '../referrals/referrals.service';
import {
  formatBusinessDate,
  getBusinessDateDay,
  parseBusinessDate,
} from '../clients/utils/business-date';
import {
  brazilCanonicalMobileToLegacyVariant,
  brazilLegacyMobileVariant,
  normalizeBrazilPhone,
} from '../clients/utils/phone-normalizer';
import { KiragoProviderError } from './kirago/kirago-provider.error';
import { buildKiragoPixPayment } from './kirago/kirago-pix-payment';
import {
  KiragoWebhookNormalizer,
  type NormalizedKiragoWebhook,
  type NormalizedMessageType,
  type NormalizedWhatsAppChatPresence,
  type NormalizedWhatsAppReceipt,
  type NormalizedWhatsAppMessage,
} from './kirago/kirago-webhook-normalizer';
import {
  WHATSAPP_PROVIDER,
  type DownloadMediaType,
  type DownloadMediaInput,
  type GetUserAvatarResult,
  type ChatPresenceInput,
  type SendTextInput,
  type WhatsAppProvider,
} from './provider/whatsapp-provider';
import { TokenEncryptionService } from './security/token-encryption.service';
import {
  type StoredWhatsAppMedia,
  WhatsAppMediaStorageService,
} from './whatsapp-media-storage.service';
import { WhatsAppVoiceConversionService } from './whatsapp-voice-conversion.service';
import { ApproveWhatsAppPendingContactDto } from './dto/approve-whatsapp-pending-contact.dto';
import { CreateWhatsAppConnectionDto } from './dto/create-whatsapp-connection.dto';
import { CreateWhatsAppConversationLabelDto } from './dto/create-whatsapp-conversation-label.dto';
import { ConfigureWhatsAppWebhookDto } from './dto/configure-whatsapp-webhook.dto';
import { EditWhatsAppConversationMessageDto } from './dto/edit-whatsapp-conversation-message.dto';
import { ForwardWhatsAppConversationMessageDto } from './dto/forward-whatsapp-conversation-message.dto';
import { IgnoreWhatsAppPendingContactDto } from './dto/ignore-whatsapp-pending-contact.dto';
import { LinkWhatsAppConversationClientDto } from './dto/link-whatsapp-conversation-client.dto';
import { ListWhatsAppConversationMessagesDto } from './dto/list-whatsapp-conversation-messages.dto';
import {
  ListWhatsAppConversationsDto,
  WhatsAppConversationAttendanceFilter,
} from './dto/list-whatsapp-conversations.dto';
import { ListWhatsAppPendingContactsDto } from './dto/list-whatsapp-pending-contacts.dto';
import { SearchWhatsAppMessagesDto } from './dto/search-whatsapp-messages.dto';
import { SendWhatsAppConversationMessageDto } from './dto/send-whatsapp-conversation-message.dto';
import { SendPaymentIntentWhatsAppDto } from './dto/send-payment-intent-whatsapp.dto';
import { SendWhatsAppMessageDto } from './dto/send-whatsapp-message.dto';
import { SetWhatsAppConversationLabelsDto } from './dto/set-whatsapp-conversation-labels.dto';
import { SetWhatsAppConversationPresenceDto } from './dto/set-whatsapp-conversation-presence.dto';
import { StartWhatsAppConversationDto } from './dto/start-whatsapp-conversation.dto';
import { UpdateWhatsAppConversationLabelDto } from './dto/update-whatsapp-conversation-label.dto';
import {
  allowedWhatsAppReactionEmojis,
  type AllowedWhatsAppReactionEmoji,
  UpdateWhatsAppMessageReactionDto,
} from './dto/update-whatsapp-message-reaction.dto';
import { WhatsAppMessageContextDto } from './dto/whatsapp-message-context.dto';
import { buildPixWhatsAppTemplate } from './pix-whatsapp-template';
import { buildWhatsAppMessageCreateDataForConversation } from './whatsapp-conversation-domain';
import { WhatsAppRealtimeService } from './whatsapp-realtime.service';
import { WhatsAppAutoReplyService } from './whatsapp-auto-reply.service';
import { WhatsAppAttendanceService } from './whatsapp-attendance.service';
import { WhatsAppPreparedSuccessorGuardService } from './whatsapp-prepared-successor-guard.service';
import { WhatsAppGroupMessagesService } from '../whatsapp-groups/whatsapp-group-messages.service';
import { ResolveWhatsAppAttendanceDto } from './dto/resolve-whatsapp-attendance.dto';
import {
  PixWhatsAppUncertainResolution,
  ResolvePixWhatsAppDispatchDto,
} from './dto/resolve-pix-whatsapp-dispatch.dto';
import { AuthorizePixWhatsAppResendDto } from './dto/authorize-pix-whatsapp-resend.dto';
import { ReconcileWhatsAppConversationContinuityDto } from './dto/reconcile-whatsapp-conversation-continuity.dto';
import { PrepareWhatsAppConversationSuccessorsDto } from './dto/prepare-whatsapp-conversation-successors.dto';
import { requiredWhatsAppProviderEvents } from './provider/whatsapp-provider';

const providerEvents = requiredWhatsAppProviderEvents;
const messagePreviewLimit = 80;
const quotedTextLimit = 240;
const pageSizeLimit = 100;
const messageSearchMinLength = 2;
const messageSearchSnippetRadius = 56;
const conversationContinuityMaxDepth = 32;
const chatPixRemoteOutcomeUnknownCode = 'CHAT_PIX_REMOTE_OUTCOME_UNKNOWN';
const chatPixPreProviderReservedCode = 'CHAT_PIX_PRE_PROVIDER_RESERVED';
const chatPixPreSendFailedCode = 'CHAT_PIX_PRE_SEND_FAILED';
const chatPixResolvedConfirmedSentCode = 'CHAT_PIX_RESOLVED_CONFIRMED_SENT';
const chatPixResolvedNotSentCode = 'CHAT_PIX_RESOLVED_NOT_SENT';
const chatPixProviderAttemptCodePrefix = 'CHAT_PIX_PROVIDER_ATTEMPT_ACTIVE:';
const chatPixRemoteOutcomeUnknownMessage =
  'Envio nao confirmado; verifique a conversa antes de tentar novamente.';
const chatPixResendAuthorizationTtlMs = 5 * 60 * 1000;
type ChatPixResendAuthorization = {
  version: 1;
  jti: string;
  actorUserId: string;
  conversationId: string;
  paymentIntentId: string;
  priorDispatchId: string;
  expiresAt: string;
};
type ConversationContinuityStatus =
  'ELIGIBLE' | 'LINKED' | 'ALREADY_LINKED' | 'NO_MATCH' | 'AMBIGUOUS';
type ConversationContinuityReason =
  | 'ELIGIBLE'
  | 'LINKED'
  | 'ALREADY_LINKED'
  | 'SUCCESSOR_CLIENT_MISSING'
  | 'SUCCESSOR_BUSINESS_IDENTITY_MISSING_OR_INVALID'
  | 'NO_SAFE_PREDECESSOR'
  | 'AMBIGUOUS_PREDECESSOR'
  | 'PREDECESSOR_BUSINESS_IDENTITY_MISSING_OR_INVALID'
  | 'BUSINESS_IDENTITY_MISMATCH'
  | 'CONTACT_IDENTITY_MISMATCH';
type ConversationContinuityResult = {
  successorConversationId: string;
  predecessorConversationId: string | null;
  status: ConversationContinuityStatus;
  reason: ConversationContinuityReason;
};
type ConversationPreparationResult = {
  predecessorConversationId: string;
  successorConversationId: string | null;
  preparationId: string | null;
  status: 'ELIGIBLE' | 'PREPARED' | 'ALREADY_PREPARED' | 'MANUAL_REVIEW' | 'CONFLICT';
  reason:
    | 'ELIGIBLE'
    | 'PREPARED'
    | 'ALREADY_PREPARED'
    | 'PREDECESSOR_NOT_FOUND'
    | 'CLIENT_MISSING'
    | 'CLIENT_IDENTITY_MISMATCH'
    | 'ACTIVE_ATTENDANCE'
    | 'PREDECESSOR_ALREADY_LINKED'
    | 'BUSINESS_IDENTITY_MISMATCH'
    | 'SUCCESSOR_ALREADY_EXISTS'
    | 'ACTIVE_OUTBOUND_DISPATCH'
    | 'PREPARATION_TERMINAL'
    | 'CONCURRENT_CHANGE';
};
const allowedImageMimeTypes = new Set(['image/jpeg', 'image/png']);
const allowedDocumentMimeTypes = new Set([
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/zip',
  'application/x-zip-compressed',
  'application/vnd.rar',
  'application/x-rar-compressed',
  'image/vnd.adobe.photoshop',
  'application/x-photoshop',
  'application/vnd.android.package-archive',
]);
const allowedDocumentExtensions = new Set([
  'pdf',
  'txt',
  'doc',
  'docx',
  'zip',
  'rar',
  'psd',
  'apk',
]);
const documentMimeTypesByExtension: Record<string, Set<string>> = {
  pdf: new Set(['application/pdf']),
  txt: new Set(['text/plain']),
  doc: new Set(['application/msword']),
  docx: new Set(['application/vnd.openxmlformats-officedocument.wordprocessingml.document']),
  zip: new Set(['application/zip', 'application/x-zip-compressed']),
  rar: new Set(['application/vnd.rar', 'application/x-rar-compressed']),
  psd: new Set(['image/vnd.adobe.photoshop', 'application/x-photoshop']),
  apk: new Set(['application/vnd.android.package-archive']),
};
const genericDocumentMimeTypes = new Set(['application/octet-stream']);
const allowedAudioMimeTypes = new Set(['audio/ogg', 'audio/mpeg', 'audio/mp4']);
const allowedVideoMimeTypes = new Set(['video/mp4']);
const allowedStickerMimeTypes = new Set(['image/webp']);
const allowedVideoExtensions = new Set(['mp4']);
const allowedVoiceInputMimeTypes = new Set(['audio/webm', 'audio/webm;codecs=opus']);
const defaultConversationMediaMaxBytes = 10 * 1024 * 1024;
const videoConversationMediaMaxBytes = 50 * 1024 * 1024;
const whatsappMessageQuoteSelect = {
  id: true,
  direction: true,
  type: true,
  text: true,
  mediaFileName: true,
  deletedAt: true,
  deletedForEveryone: true,
} satisfies Prisma.WhatsAppMessageSelect;
const whatsappMessageReplyInclude = {
  replyTo: { select: whatsappMessageQuoteSelect },
  reactions: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.WhatsAppMessageInclude;

type ConversationMediaUploadFile = {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
};

type PreparedConversationMedia = {
  kind: 'IMAGE' | 'DOCUMENT' | 'AUDIO' | 'VIDEO' | 'STICKER';
  dataUrl: string;
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  durationSeconds: number | null;
};

type ForwardMessageMetadata = {
  forwardedFromConversationId: string;
  forwardedFromMessageId: string;
  forwardPtt?: boolean;
};

type NormalizedInboundReaction = {
  providerReactionId: string | null;
  targetProviderMessageId: string | null;
  emoji: string | null;
  isFromMe: boolean;
  targetFromMe: boolean | null;
  remoteJid: string | null;
  remove: boolean;
  senderTimestampMS: string | null;
};

type ConversationMediaDownload = Omit<DownloadMediaInput, 'type'>;

type ConversationLocalMedia = {
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
};

type DownloadedConversationMedia = {
  buffer: Buffer;
  contentLength: number;
  disposition: 'inline' | 'attachment';
  fileName: string;
  mimetype: string;
};

type SavedStickerResult = {
  id: string;
  mimeType: string;
  previewUrl: string;
  createdAt: Date;
  updatedAt: Date;
};

type MediaDebugFieldSummary = {
  present: boolean;
  type: string | null;
  length: number | null;
};

type WhatsAppMessageLookupClient = Pick<Prisma.TransactionClient, 'whatsAppMessage'>;

type MediaDebugValueSummary = MediaDebugFieldSummary & {
  value?: string | number | boolean | null;
};

type MediaDebugPayload = {
  mediaType: 'IMAGE' | 'DOCUMENT' | 'AUDIO' | 'VIDEO';
  isFromMe: boolean;
  providerMessageId: string | null;
  instanceName: string | null;
  messageKeys: string[];
  mediaKeys: string[];
  nestedObjectKeys: Record<string, string[]>;
  url: MediaDebugFieldSummary;
  directPath: MediaDebugFieldSummary;
  mediaKey: MediaDebugFieldSummary;
  mimetype: MediaDebugValueSummary;
  fileEncSHA256: MediaDebugFieldSummary;
  fileSHA256: MediaDebugFieldSummary;
  fileLength: MediaDebugValueSummary;
  fileName?: {
    present: boolean;
    extension: string | null;
    length: number | null;
  };
  caption: {
    present: boolean;
    length: number | null;
  };
};

type InitialActivationResult = {
  initialReceivableId?: string | null;
  paymentIntentId?: string | null;
  messageDispatchId?: string | null;
  warning?: string | null;
  message?: string | null;
  reusedApproval?: boolean;
};

type PixPaymentIntentForWhatsApp = Prisma.PaymentIntentGetPayload<{
  include: {
    receivable: {
      include: {
        client: true;
        clientReference: true;
      };
    };
    paymentGroup: {
      include: {
        client: true;
        items: {
          include: {
            receivable: {
              include: {
                clientReference: true;
              };
            };
          };
          orderBy: { createdAt: 'asc' };
        };
      };
    };
  };
}>;

type PixWhatsAppDispatchItem = {
  receivableId: string;
  clientReferenceId: string;
  amount: Prisma.Decimal;
  dueDate: Date;
  referenceSnapshot: string;
  statusSnapshot: ReceivableStatus;
};

type PixWhatsAppTemplateSnapshot = {
  title: string;
  body: string;
  button: {
    name: string;
    buttonParamsJson: {
      display_text?: string;
    };
  };
};

type PixWhatsAppPresentationSnapshot =
  | {
      format: 'CTA_COPY';
      amount: string;
      displayText: string;
      referenceId: string;
      itemName: string;
    }
  | {
      format: 'PIX_PAYMENT';
      merchantName: string;
      amount: string;
      displayText: string;
      referenceId: string;
      itemName: string;
    };

type PixWhatsAppDeliveryMode = 'TEXT' | 'BUTTONS';

type PixWhatsAppContext = {
  targetConversationId?: string;
  additionalMessage?: string;
} & (
  | {
      kind: 'INDIVIDUAL';
      client: NonNullable<NonNullable<PixPaymentIntentForWhatsApp['receivable']>['client']>;
      clientEventClientId: string;
      receivable: NonNullable<PixPaymentIntentForWhatsApp['receivable']>;
      phone: string;
      isInternational: boolean;
      deliveryMode: PixWhatsAppDeliveryMode;
      dispatchItems: [];
      description: string;
      metadata: Record<string, unknown>;
      templateItems?: never;
    }
  | {
      kind: 'MANUAL_CHARGE';
      client: NonNullable<NonNullable<PixPaymentIntentForWhatsApp['receivable']>['client']> | null;
      clientEventClientId: string | null;
      receivable: NonNullable<PixPaymentIntentForWhatsApp['receivable']>;
      phone: string;
      isInternational: boolean;
      deliveryMode: PixWhatsAppDeliveryMode;
      dispatchItems: [];
      description: string;
      metadata: Record<string, unknown>;
      templateItems?: never;
    }
  | {
      kind: 'GROUPED';
      client: NonNullable<PixPaymentIntentForWhatsApp['paymentGroup']>['client'];
      clientEventClientId: string;
      paymentGroup: NonNullable<PixPaymentIntentForWhatsApp['paymentGroup']>;
      phone: string;
      isInternational: boolean;
      deliveryMode: PixWhatsAppDeliveryMode;
      dispatchItems: PixWhatsAppDispatchItem[];
      description: string;
      metadata: Record<string, unknown>;
      templateItems: Array<{ reference: string; amount: Prisma.Decimal }>;
    }
);

type PixWhatsAppConversationMessageResult = {
  id: string;
  conversationId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  created: boolean;
};

type WhatsAppConversationForPresenter = Prisma.WhatsAppConversationGetPayload<{
  include: {
    client: {
      select: {
        id: true;
        name: true;
        phone: true;
        phoneNormalized: true;
        phoneE164: true;
      };
    };
    whatsAppConnection: {
      select: {
        name: true;
        providerInstanceName: true;
        providerUserId: true;
      };
    };
  };
}> & {
  labelAssignments?: Array<{
    label: { id: string; name: string; color: WhatsAppConversationLabelColor };
  }>;
  attendances?: Array<{
    id: string;
    status: 'PENDING' | 'IN_PROGRESS' | 'RESOLVED';
    openedAt: Date;
    firstAgentReplyAt: Date | null;
    inboundMessagesCount: number;
    outboundMessagesCount: number;
  }>;
  autoReplyExecutions?: Array<{
    id: string;
    sentAt: Date | null;
    config: { mode: 'AWAY' | 'SERVICE_UNAVAILABLE' | 'CUSTOM' };
  }>;
  predecessorPreparation?: {
    id: string;
    status: 'PREPARED' | 'ACTIVATED' | 'CANCELLED' | 'FAILED';
    targetConnectionId: string;
    successorConversationId: string | null;
  } | null;
};

type WhatsAppConversationMessageQuote = Pick<
  WhatsAppMessage,
  'id' | 'direction' | 'type' | 'text' | 'mediaFileName' | 'deletedAt' | 'deletedForEveryone'
>;

type WhatsAppConversationMessageForPresenter = WhatsAppMessage & {
  replyTo?: WhatsAppConversationMessageQuote | null;
  reactions?: WhatsAppMessageReaction[];
};

type WhatsAppReplyTargetMessage = Pick<
  WhatsAppMessage,
  | 'id'
  | 'conversationId'
  | 'whatsAppConnectionId'
  | 'provider'
  | 'providerMessageId'
  | 'type'
  | 'text'
  | 'mediaFileName'
  | 'deletedAt'
  | 'deletedForEveryone'
>;

type ResolvedWhatsAppReplyTarget = {
  message: WhatsAppReplyTargetMessage;
  providerReply: NonNullable<SendTextInput['reply']>;
  quotedText: string;
};

type InboundConversationPresenceState = 'typing' | 'recording_audio';
type ConversationPresenceState = InboundConversationPresenceState | null;
const chatPresenceLidConversationCacheTtlMs = 24 * 60 * 60 * 1000;
const chatPresenceLidConversationCacheMaxEntries = 1000;
const chatPresenceRemoteLidLookupConversationLimit = 10;
const avatarPositiveCacheTtlMs = 60 * 60 * 1000;
const avatarNegativeCacheTtlMs = 10 * 60 * 1000;

type WhatsAppConversationAvatarResponse = {
  available: boolean;
  url: string | null;
};

type WhatsAppAvatarCacheValue = GetUserAvatarResult & {
  expiresAt: number;
};

@Injectable()
export class WhatsAppService {
  static readonly conversationMediaMaxBytes = defaultConversationMediaMaxBytes;
  static readonly conversationVideoMaxBytes = videoConversationMediaMaxBytes;
  static readonly conversationUploadMaxBytes = WhatsAppService.conversationVideoMaxBytes;
  static readonly conversationVoiceMaxBytes = 5 * 1024 * 1024;

  private readonly logger = new Logger(WhatsAppService.name);
  private readonly markReadInFlight = new Map<
    string,
    Promise<ReturnType<WhatsAppService['presentConversation']>>
  >();
  private readonly chatPresenceLidConversationCache = new Map<
    string,
    { conversationId: string; expiresAt: number }
  >();
  private readonly chatPresencePhoneLidCache = new Map<
    string,
    { lid: string; expiresAt: number }
  >();
  private readonly chatPresenceRemoteLidLookupInFlight = new Map<string, Promise<string | null>>();
  private readonly avatarCache = new Map<string, WhatsAppAvatarCacheValue>();
  private readonly avatarInFlight = new Map<string, Promise<GetUserAvatarResult>>();
  private readonly messageActionQueue = new Map<string, Promise<void>>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(WHATSAPP_PROVIDER) private readonly provider: WhatsAppProvider,
    @Inject(PlansService)
    private readonly plansService: PlansService,
    @Inject(FinanceService)
    private readonly financeService: FinanceService,
    @Inject(TokenEncryptionService)
    private readonly encryption: TokenEncryptionService,
    @Inject(ConfigService)
    private readonly config: ConfigService,
    @Inject(KiragoWebhookNormalizer)
    private readonly normalizer: KiragoWebhookNormalizer,
    @Inject(WhatsAppMediaStorageService)
    private readonly mediaStorage: WhatsAppMediaStorageService,
    @Inject(WhatsAppVoiceConversionService)
    private readonly voiceConversion: WhatsAppVoiceConversionService,
    @Inject(WhatsAppPreparedSuccessorGuardService)
    private readonly preparedSuccessorGuard: WhatsAppPreparedSuccessorGuardService,
    @Optional()
    @Inject(WhatsAppRealtimeService)
    private readonly realtime?: WhatsAppRealtimeService,
    @Optional()
    @Inject(ReferralsService)
    private readonly referralsService?: ReferralsService,
    @Optional()
    @Inject(WhatsAppAutoReplyService)
    private readonly autoReplyService?: WhatsAppAutoReplyService,
    @Optional()
    @Inject(WhatsAppAttendanceService)
    private readonly attendanceService?: WhatsAppAttendanceService,
    @Optional()
    @Inject(WhatsAppGroupMessagesService)
    private readonly groupMessagesService?: WhatsAppGroupMessagesService,
  ) {}

  private emitConversationUpdated(conversationId: string) {
    try {
      this.realtime?.emitConversationUpdated(conversationId);
    } catch (error) {
      this.logger.warn(
        `Falha ao emitir evento WhatsApp conversation.updated conversation=${conversationId} message=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    }
  }

  private emitMessageCreated(
    conversationId: string,
    messageId: string,
    direction: 'INBOUND' | 'OUTBOUND',
  ) {
    try {
      this.realtime?.emitMessageCreated(conversationId, messageId, direction);
    } catch (error) {
      this.logger.warn(
        `Falha ao emitir evento WhatsApp message.created conversation=${conversationId} message=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    }
  }

  private emitMessageUpdated(conversationId: string, messageId: string) {
    try {
      this.realtime?.emitMessageUpdated(conversationId, messageId);
    } catch (error) {
      this.logger.warn(
        `Falha ao emitir evento WhatsApp message.updated conversation=${conversationId} message=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    }
  }

  private emitConversationPresence(conversationId: string, state: ConversationPresenceState) {
    try {
      this.realtime?.emitConversationPresence(conversationId, state);
    } catch (error) {
      this.logger.warn(
        `Falha ao emitir evento WhatsApp conversation.presence conversation=${conversationId} message=${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    }
  }

  async getConnection() {
    const connection = await this.findPrimaryConnection();
    return connection ? this.presentConnection(connection) : null;
  }

  async listUsableConnections() {
    const connections = await this.prisma.whatsAppConnection.findMany({
      where: {
        status: 'CONNECTED',
        connected: true,
        loggedIn: true,
      },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
    });

    return connections.map((connection) => this.presentConnection(connection));
  }

  async diagnoseBusinessIdentities() {
    const connections = await this.prisma.whatsAppConnection.findMany({
      where: {
        provider: 'KIRAGO',
        OR: [
          { status: 'CONNECTED', connected: true, loggedIn: true },
          { conversations: { some: {} } },
        ],
      },
      include: { _count: { select: { conversations: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const items: Array<{
      connectionId: string;
      scope: 'ACTIVE' | 'PREDECESSOR_CANDIDATE';
      operational: boolean;
      conversationCount: number;
      storedIdentity: 'VALID' | 'MISSING' | 'INVALID';
      providerIdentity: 'VALID' | 'MISSING' | 'INVALID' | 'UNAVAILABLE';
      identitiesMatch: boolean | null;
      source: 'KIRAGO_SESSION_STATUS';
    }> = [];

    for (const connection of connections) {
      const storedIdentity = this.classifyBusinessWhatsAppIdentity(connection.phone);
      let providerIdentity: 'VALID' | 'MISSING' | 'INVALID' | 'UNAVAILABLE' = 'UNAVAILABLE';
      let identitiesMatch: boolean | null = null;

      try {
        const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);
        const providerStatus = await this.provider.getStatus(instanceToken);
        providerIdentity = this.classifyBusinessWhatsAppIdentity(providerStatus.phone);
        const providerCanonical = this.normalizeBusinessWhatsAppIdentity(providerStatus.phone);
        const storedCanonical = this.normalizeBusinessWhatsAppIdentity(connection.phone);
        identitiesMatch = providerCanonical ? providerCanonical === storedCanonical : null;
      } catch (error) {
        this.logger.warn(
          `WhatsApp business identity diagnostic connection=${connection.id} ` +
            `source=KIRAGO_SESSION_STATUS outcome=UNAVAILABLE error=${this.sanitizeError(error)}`,
        );
      }

      items.push({
        connectionId: connection.id,
        scope:
          connection.status === 'CONNECTED' && connection.connected && connection.loggedIn
            ? 'ACTIVE'
            : 'PREDECESSOR_CANDIDATE',
        operational:
          connection.status === 'CONNECTED' && connection.connected && connection.loggedIn,
        conversationCount: connection._count.conversations,
        storedIdentity,
        providerIdentity,
        identitiesMatch,
        source: 'KIRAGO_SESSION_STATUS',
      });
    }

    const summary = items.reduce<Record<string, number>>((counts, item) => {
      const key = `${item.scope}_${item.providerIdentity}`;
      counts[key] = (counts[key] ?? 0) + 1;
      return counts;
    }, {});

    return { summary, connections: items };
  }

  async refreshBusinessIdentity(connectionId: string) {
    const connection = await this.prisma.whatsAppConnection.findUnique({
      where: { id: connectionId },
    });
    if (!connection || connection.provider !== 'KIRAGO') {
      throw new NotFoundException('Conexao WhatsApp Kirago nao encontrada.');
    }

    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);
    const providerStatus = await this.mapProviderError(() =>
      this.provider.getStatus(instanceToken),
    );
    const providerIdentity = this.normalizeBusinessWhatsAppIdentity(providerStatus.phone);
    if (!providerIdentity) {
      this.logger.warn(
        `WhatsApp business identity refresh connection=${connection.id} ` +
          'source=KIRAGO_SESSION_STATUS outcome=REJECTED_MISSING_OR_INVALID',
      );
      throw new ConflictException(
        'A Kirago nao retornou identidade empresarial valida para esta conexao.',
      );
    }

    const currentIdentity = this.normalizeBusinessWhatsAppIdentity(connection.phone);
    if (currentIdentity === providerIdentity) {
      this.logger.log(
        `WhatsApp business identity refresh connection=${connection.id} ` +
          'source=KIRAGO_SESSION_STATUS outcome=UNCHANGED',
      );
      return this.presentConnection(connection);
    }

    const updated = await this.prisma.whatsAppConnection.update({
      where: { id: connection.id },
      data: { phone: providerIdentity },
    });
    this.logger.log(
      `WhatsApp business identity refresh connection=${connection.id} ` +
        'source=KIRAGO_SESSION_STATUS outcome=UPDATED',
    );
    return this.presentConnection(updated);
  }

  async provisionConnection(dto: CreateWhatsAppConnectionDto) {
    const existing = await this.findPrimaryConnection();

    if (existing && existing.status !== 'ERROR') {
      throw new ConflictException('Ja existe uma conexao WhatsApp configurada.');
    }

    const instanceToken = this.generateInstanceToken();
    const webhookUrl = this.webhookUrl();
    const providerName = this.providerConnectionName(dto.name);
    const provisioned = await this.mapProviderError(() =>
      this.provider.provisionConnection({
        name: providerName,
        instanceToken,
        webhookUrl,
        events: providerEvents,
      }),
    );

    const connection = await this.prisma.whatsAppConnection.create({
      data: {
        name: dto.name.trim(),
        provider: 'KIRAGO',
        providerUserId: provisioned.providerUserId,
        providerInstanceName: providerName,
        providerTokenEncrypted: this.encryption.encrypt(instanceToken),
        status: 'DISCONNECTED',
        webhookConfigured: provisioned.webhookConfigured,
      },
    });

    return this.presentConnection(connection);
  }

  async connect() {
    const connection = await this.requireConnection();
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);

    await this.prisma.whatsAppConnection.update({
      where: { id: connection.id },
      data: { status: 'CONNECTING' },
    });

    try {
      await this.mapConnectionProviderError(connection, () => this.provider.connect(instanceToken));
    } catch (error) {
      if (!this.isRemoteInstanceMissingConflict(error)) {
        await this.prisma.whatsAppConnection.update({
          where: { id: connection.id },
          data: {
            status: 'DISCONNECTED',
            connected: false,
            loggedIn: false,
            lastStatusAt: new Date(),
          },
        });
      }
      throw error;
    }

    return this.refreshStatus(connection.id);
  }

  async refreshStatus(connectionId?: string) {
    const connection = connectionId
      ? await this.prisma.whatsAppConnection.findUnique({ where: { id: connectionId } })
      : await this.requireConnection();

    if (!connection) {
      throw new NotFoundException('Conexao WhatsApp nao encontrada.');
    }

    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);
    const providerStatus = await this.mapConnectionProviderError(connection, () =>
      this.provider.getStatus(instanceToken),
    );
    const status = this.mapStatus(providerStatus.connected, providerStatus.loggedIn);
    const connectedAt =
      status === 'CONNECTED' && !connection.connectedAt ? new Date() : connection.connectedAt;
    const providerBusinessIdentity = this.normalizeBusinessWhatsAppIdentity(providerStatus.phone);
    const currentBusinessIdentity = this.normalizeBusinessWhatsAppIdentity(connection.phone);
    const nextBusinessPhone = providerBusinessIdentity ?? connection.phone;

    const identityOutcome = providerStatus.phone
      ? providerBusinessIdentity
        ? providerBusinessIdentity === currentBusinessIdentity
          ? 'UNCHANGED'
          : 'UPDATED'
        : 'REJECTED_INVALID'
      : 'SOURCE_MISSING';
    const identityLog =
      `WhatsApp business identity refresh connection=${connection.id} ` +
      `source=KIRAGO_SESSION_STATUS outcome=${identityOutcome}`;
    if (identityOutcome === 'REJECTED_INVALID' || identityOutcome === 'SOURCE_MISSING') {
      this.logger.warn(identityLog);
    } else {
      this.logger.log(identityLog);
    }

    const updated = await this.prisma.whatsAppConnection.update({
      where: { id: connection.id },
      data: {
        status,
        connected: providerStatus.connected,
        loggedIn: providerStatus.loggedIn,
        phone: nextBusinessPhone,
        lastStatusAt: new Date(),
        connectedAt,
      },
    });

    return this.presentConnection(updated);
  }

  async getQrCode() {
    const connection = await this.requireConnection();
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);
    const qrCode = await this.mapProviderError(() => this.provider.getQrCode(instanceToken));

    if (!qrCode) {
      throw new BadRequestException('QR Code nao disponivel para esta conexao.');
    }

    return { qrCode };
  }

  async disconnect() {
    const connection = await this.requireConnection();
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);

    await this.mapProviderError(() => this.provider.disconnect(instanceToken));

    const updated = await this.prisma.whatsAppConnection.update({
      where: { id: connection.id },
      data: {
        status: 'DISCONNECTED',
        connected: false,
        loggedIn: false,
        lastStatusAt: new Date(),
      },
    });

    return this.presentConnection(updated);
  }

  async logout() {
    const connection = await this.requireConnection();
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);

    await this.mapProviderError(() => this.provider.logout(instanceToken));

    const updated = await this.prisma.whatsAppConnection.update({
      where: { id: connection.id },
      data: {
        status: 'DISCONNECTED',
        connected: false,
        loggedIn: false,
        connectedAt: null,
        lastStatusAt: new Date(),
      },
    });

    return this.presentConnection(updated);
  }

  async getWebhook() {
    const connection = await this.requireConnection();
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);
    const webhook = await this.mapProviderError(() => this.provider.getWebhook(instanceToken));
    return this.redactWebhookToken(webhook);
  }

  async configureWebhook(dto: ConfigureWhatsAppWebhookDto = {}) {
    const connection = await this.requireConnection();
    const webhookUrl = this.webhookUrl(dto.webhookUrl);
    const events = dto.events?.length ? dto.events : providerEvents;
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);

    await this.mapProviderError(() =>
      this.provider.configureWebhook(instanceToken, webhookUrl, events),
    );

    const updated = await this.prisma.whatsAppConnection.update({
      where: { id: connection.id },
      data: { webhookConfigured: true },
    });

    return this.presentConnection(updated);
  }

  async sendManualMessage(dto: SendWhatsAppMessageDto, actorUserId: string) {
    const connection = await this.requireConnection();

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp nao esta operacional.');
    }

    const client = await this.prisma.client.findUnique({ where: { id: dto.clientId } });

    if (!client) {
      throw new NotFoundException('Cliente nao encontrado.');
    }

    if (!client.phoneNormalized) {
      throw new BadRequestException('Cliente nao possui telefone valido.');
    }

    const initialRecipient = this.resolveWhatsAppOutboundRecipient(client, 'BR_OPERATIONAL');
    const phone = initialRecipient.digits;
    const body = dto.body.trim();

    if (!body) {
      throw new BadRequestException('Mensagem obrigatoria.');
    }

    const requestId = dto.requestId?.trim() || randomUUID();
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);

    const { dispatch, created } = await this.createPendingDispatch({
      clientId: client.id,
      connectionId: connection.id,
      phone,
      body,
      requestId,
    });

    if (!created || dispatch.status === 'SENT') {
      return this.presentDispatch(dispatch);
    }

    try {
      const latestClient = await this.prisma.client.findUnique({ where: { id: client.id } });

      if (!latestClient?.phoneNormalized) {
        throw new ConflictException('Cliente nao possui mais telefone valido para WhatsApp.');
      }

      const latestRecipient = this.resolveWhatsAppOutboundRecipient(latestClient, 'BR_OPERATIONAL');
      if (latestRecipient.digits !== dispatch.phone) {
        throw new ConflictException(
          'Telefone do cliente foi alterado antes do envio. Tente novamente.',
        );
      }

      await this.preparedSuccessorGuard.assertAutomatedOutboundAllowed(
        connection.id,
        latestRecipient.digits,
      );

      const result = await this.mapProviderError(() =>
        this.provider.sendText(instanceToken, { phone, body, requestId }),
      );

      const updated = await this.prisma.$transaction(async (tx) => {
        const sent = await tx.messageDispatch.update({
          where: { id: dispatch.id },
          data: {
            status: 'SENT',
            providerMessageId: result.providerMessageId,
            sentAt: new Date(),
            errorMessage: null,
          },
          include: { client: true, whatsAppConnection: true },
        });

        await tx.clientEvent.create({
          data: {
            clientId: client.id,
            type: 'WHATSAPP_MESSAGE_SENT',
            title: 'Mensagem manual enviada pelo WhatsApp.',
            description: this.messagePreview(body),
            metadata: {
              messageDispatchId: sent.id,
              requestId,
            },
            createdByUserId: actorUserId,
          },
        });

        return sent;
      });

      return this.presentDispatch(updated);
    } catch (error) {
      const updated = await this.prisma.messageDispatch.update({
        where: { id: dispatch.id },
        data: {
          status: 'FAILED',
          errorMessage: this.sanitizePixSendError(error),
        },
        include: { client: true, whatsAppConnection: true },
      });

      return this.presentDispatch(updated);
    }
  }

  async sendPixPaymentIntent(
    paymentIntentId: string,
    actorUserId: string,
    dto: SendPaymentIntentWhatsAppDto = {},
  ) {
    const targetConversation = dto.conversationId
      ? await this.loadPixTargetConversation(dto.conversationId)
      : null;
    const connection = targetConversation?.whatsAppConnection ?? (await this.requireConnection());

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp nao esta operacional.');
    }

    const intent = await this.loadPixPaymentIntent(paymentIntentId);

    this.validatePixIntentForWhatsApp(intent);
    const financialContext = await this.buildPixWhatsAppContext(intent);
    const context = targetConversation
      ? this.retargetPixWhatsAppContext(financialContext, targetConversation, dto)
      : financialContext;
    if (!targetConversation) {
      await this.assertExistingInternationalPixConversation(connection, context);
    }
    const template = this.buildPixDeliveryTemplate(context, intent);
    const resendAuthorization =
      targetConversation && dto.resendAuthorization
        ? this.parseChatPixResendAuthorization(dto.resendAuthorization, {
            actorUserId,
            conversationId: targetConversation.id,
            paymentIntentId: intent.id,
          })
        : null;
    const requestId = targetConversation
      ? `${this.chatPixDispatchScope(targetConversation.id, intent.id)}${
          resendAuthorization
            ? `resend:${resendAuthorization.jti}`
            : (dto.requestId ?? randomUUID())
        }`
      : `pix-whatsapp:${intent.id}`;
    const pendingDispatchInput = {
      clientId: context.client?.id ?? null,
      connectionId: connection.id,
      phone: context.phone,
      body: template.body,
      requestId,
      origin: 'MANUAL' as MessageDispatchOrigin,
      idempotencyKey: requestId,
      dispatchItems: context.dispatchItems,
      ...(context.kind === 'INDIVIDUAL'
        ? {
            receivableId: context.receivable.id,
            ...(context.receivable.clientReferenceId
              ? { clientReferenceId: context.receivable.clientReferenceId }
              : {}),
          }
        : {}),
      ...(context.kind === 'MANUAL_CHARGE'
        ? {
            receivableId: context.receivable.id,
          }
        : {}),
    };
    const { dispatch, created } = targetConversation
      ? await this.reserveConversationPixDispatch({
          ...pendingDispatchInput,
          conversationId: targetConversation.id,
          paymentIntentId: intent.id,
          ...(resendAuthorization ? { resendAuthorization } : {}),
        })
      : await this.createPendingDispatch(pendingDispatchInput);

    if (resendAuthorization && !created) {
      return this.presentPixSendResult(
        dispatch,
        dispatch.status === 'SENT',
        true,
        dispatch.status === 'SENT'
          ? undefined
          : 'Autorizacao de reenvio ja consumida. Solicite uma nova autorizacao explicita.',
      );
    }

    if (
      targetConversation &&
      !created &&
      (dispatch.status === 'PENDING' ||
        dispatch.status === 'PROCESSING' ||
        (dispatch.status === 'FAILED' && dispatch.errorCode === chatPixRemoteOutcomeUnknownCode))
    ) {
      return this.presentPixSendResult(dispatch, false, true, chatPixRemoteOutcomeUnknownMessage);
    }

    if (!created && context.isInternational && dispatch.status !== 'SENT') {
      return this.presentPixSendResult(dispatch, false, true);
    }

    if ((!created && dispatch.status !== 'FAILED') || dispatch.status === 'SENT') {
      if (dispatch.status === 'SENT') {
        const message = await this.ensureSentPixWhatsAppConversationMessage({
          connection,
          context,
          dispatch,
          intent,
          template,
        });
        if (message?.created) {
          this.emitMessageCreated(message.conversationId, message.id, message.direction);
          this.emitConversationUpdated(message.conversationId);
        }
      }
      return this.presentPixSendResult(dispatch, true, true);
    }

    let providerAttempted = false;
    let providerAttemptActivated = false;
    const providerAttemptId = targetConversation ? randomUUID() : null;
    const providerAttemptCode = providerAttemptId
      ? this.chatPixProviderAttemptCode(providerAttemptId)
      : null;
    try {
      const latestTargetConversation = dto.conversationId
        ? await this.loadPixTargetConversation(dto.conversationId)
        : null;
      const latestConnection =
        latestTargetConversation?.whatsAppConnection ?? (await this.requireConnection());
      if (
        latestConnection.id !== connection.id ||
        latestConnection.status !== 'CONNECTED' ||
        !latestConnection.connected ||
        !latestConnection.loggedIn
      ) {
        throw new ConflictException('Conexao WhatsApp foi alterada antes do envio.');
      }
      const latestIntent = await this.loadPixPaymentIntent(paymentIntentId);
      this.validatePixIntentForWhatsApp(latestIntent);
      const latestFinancialContext = await this.buildPixWhatsAppContext(latestIntent);
      const latestContext = latestTargetConversation
        ? this.retargetPixWhatsAppContext(latestFinancialContext, latestTargetConversation, dto)
        : latestFinancialContext;
      if (!latestTargetConversation) {
        await this.assertExistingInternationalPixConversation(latestConnection, latestContext);
      }
      const latestTemplate = this.buildPixDeliveryTemplate(latestContext, latestIntent);
      const nativePixPayment = await this.buildNativePixPaymentInput(
        latestIntent,
        latestContext,
        latestTemplate,
      );
      const pixPresentation: PixWhatsAppPresentationSnapshot | undefined =
        latestContext.deliveryMode !== 'BUTTONS'
          ? undefined
          : nativePixPayment
            ? {
                format: 'PIX_PAYMENT',
                merchantName: nativePixPayment.pixPayment.merchantName,
                amount: latestIntent.amount.toString(),
                displayText: nativePixPayment.pixPayment.displayText,
                referenceId: nativePixPayment.pixPayment.referenceId,
                itemName: nativePixPayment.pixPayment.itemName,
              }
            : {
                format: 'CTA_COPY',
                amount: latestIntent.amount.toString(),
                displayText:
                  latestTemplate.button.buttonParamsJson.display_text ?? 'Copiar Chave PIX',
                referenceId: latestIntent.id,
                itemName: this.pixWhatsAppItemName(latestContext),
              };

      if (
        latestContext.phone !== dispatch.phone ||
        latestContext.isInternational !== context.isInternational ||
        latestContext.deliveryMode !== context.deliveryMode ||
        latestContext.targetConversationId !== context.targetConversationId ||
        latestContext.additionalMessage !== context.additionalMessage ||
        latestTemplate.body !== template.body ||
        latestIntent.pixCopyPaste !== intent.pixCopyPaste ||
        latestIntent.providerTransactionId !== intent.providerTransactionId ||
        latestIntent.amount.toString() !== intent.amount.toString()
      ) {
        throw new ConflictException(
          'Dados do PIX ou destinatario foram alterados antes do envio. Tente novamente.',
        );
      }

      await this.preparedSuccessorGuard.assertAutomatedOutboundAllowed(
        latestConnection.id,
        latestContext.phone,
      );

      if (resendAuthorization) {
        if (new Date(resendAuthorization.expiresAt).getTime() <= Date.now()) {
          throw new ConflictException('Autorizacao de reenvio expirou antes do envio.');
        }
        const prior = await this.prisma.messageDispatch.findUnique({
          where: { id: resendAuthorization.priorDispatchId },
          select: { requestId: true, status: true, errorCode: true },
        });
        const priorIsConfirmedSent =
          prior?.status === 'SENT' ||
          (prior?.status === 'IGNORED' && prior.errorCode === chatPixResolvedConfirmedSentCode);
        if (
          !prior ||
          !prior.requestId.startsWith(
            this.chatPixDispatchScope(resendAuthorization.conversationId, latestIntent.id),
          ) ||
          !priorIsConfirmedSent
        ) {
          throw new ConflictException('Envio anterior deixou de ser elegivel para reenvio.');
        }
      }

      const instanceToken = this.encryption.decrypt(latestConnection.providerTokenEncrypted);
      const sendToProvider = () =>
        this.mapProviderError(() =>
          latestContext.deliveryMode === 'TEXT'
            ? this.provider.sendText(instanceToken, {
                phone: latestContext.phone,
                body: latestTemplate.body,
                requestId,
              })
            : nativePixPayment
              ? this.provider.sendPixPayment(instanceToken, nativePixPayment)
              : this.provider.sendButtons(instanceToken, {
                  phone: latestContext.phone,
                  title: latestTemplate.title,
                  body: latestTemplate.body,
                  buttons: [latestTemplate.button],
                }),
        );

      const persistAcceptedProviderResult = async (
        tx: Prisma.TransactionClient,
        providerMessageId: string,
        activeAttemptCode?: string,
      ) => {
        let sent;
        if (activeAttemptCode) {
          const finalized = await tx.messageDispatch.updateMany({
            where: {
              id: dispatch.id,
              status: 'PROCESSING',
              errorCode: activeAttemptCode,
            },
            data: {
              status: 'SENT',
              providerMessageId,
              sentAt: new Date(),
              errorCode: null,
              errorMessage: null,
            },
          });
          if (finalized.count !== 1) {
            throw new ConflictException(
              'Tentativa PIX perdeu a identidade antes da finalizacao; retorno tardio bloqueado.',
            );
          }
          sent = await tx.messageDispatch.findUniqueOrThrow({
            where: { id: dispatch.id },
            include: { client: true, whatsAppConnection: true },
          });
        } else {
          sent = await tx.messageDispatch.update({
            where: { id: dispatch.id },
            data: {
              status: 'SENT',
              providerMessageId,
              sentAt: new Date(),
              errorCode: null,
              errorMessage: null,
            },
            include: { client: true, whatsAppConnection: true },
          });
        }

        if (context.clientEventClientId) {
          await tx.clientEvent.create({
            data: {
              clientId: context.clientEventClientId,
              type: 'WHATSAPP_MESSAGE_SENT',
              title:
                context.kind === 'GROUPED'
                  ? 'PIX agrupado enviado pelo WhatsApp.'
                  : context.kind === 'MANUAL_CHARGE'
                    ? 'PIX de cobranca avulsa enviado pelo WhatsApp.'
                    : 'PIX enviado pelo WhatsApp.',
              description: context.description,
              metadata: {
                messageDispatchId: sent.id,
                paymentIntentId: intent.id,
                provider: intent.provider,
                providerTransactionId: intent.providerTransactionId,
                phoneMasked: this.maskPhone(latestContext.phone),
                amount: latestIntent.amount.toString(),
                channel: 'WHATSAPP',
                buttonFormat: nativePixPayment ? 'PIX_PAYMENT_EVP_EVALUATION' : 'CTA_COPY',
                ...(resendAuthorization
                  ? {
                      resendAuthorizationId: resendAuthorization.jti,
                      priorMessageDispatchId: resendAuthorization.priorDispatchId,
                    }
                  : {}),
                ...latestContext.metadata,
              },
              createdByUserId: actorUserId,
            },
          });
        }

        if (latestContext.kind === 'MANUAL_CHARGE') {
          await this.createManualChargeWhatsAppAuditEvent(tx, {
            actorUserId,
            dispatchId: sent.id,
            intent: latestIntent,
            phone: latestContext.phone,
            receivable: latestContext.receivable,
          });
        }

        const message = await this.upsertPixWhatsAppConversationMessage(tx, {
          connection: latestConnection,
          context: latestContext,
          dispatch: sent,
          intent: latestIntent,
          template: latestTemplate,
          ...(pixPresentation ? { pixPresentation } : {}),
        });

        return { dispatch: sent, message };
      };

      let completed: Awaited<ReturnType<typeof persistAcceptedProviderResult>>;
      if (targetConversation && providerAttemptId && providerAttemptCode) {
        const scope = this.chatPixDispatchScope(targetConversation.id, latestIntent.id);
        await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
          const activated = await tx.messageDispatch.updateMany({
            where: { id: dispatch.id, status: dispatch.status },
            data: {
              status: 'PROCESSING',
              errorCode: providerAttemptCode,
              errorMessage: this.chatPixProviderAttemptMessage(providerAttemptId),
            },
          });
          if (activated.count !== 1) {
            throw new ConflictException('Envio PIX mudou antes de iniciar a tentativa remota.');
          }
        });
        providerAttemptActivated = true;

        // A chamada remota nunca pode manter uma transacao/conexao PostgreSQL aberta. A reserva
        // persistente acima e a identidade da tentativa sao o bloqueio conservador entre processos.
        providerAttempted = true;
        const result = await sendToProvider();
        if (!result.providerMessageId) {
          throw new BadGatewayException(
            'Kirago confirmou a requisicao sem retornar identificador da mensagem.',
          );
        }
        const providerMessageId = result.providerMessageId;
        completed = await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
          return persistAcceptedProviderResult(tx, providerMessageId, providerAttemptCode);
        });
      } else {
        providerAttempted = true;
        const result = await sendToProvider();
        if (!result.providerMessageId) {
          throw new BadGatewayException(
            'Kirago confirmou a requisicao sem retornar identificador da mensagem.',
          );
        }
        const providerMessageId = result.providerMessageId;
        completed = await this.prisma.$transaction((tx) =>
          persistAcceptedProviderResult(tx, providerMessageId),
        );
      }

      const { dispatch: updated, message } = completed;

      if (message?.created) {
        this.emitMessageCreated(message.conversationId, message.id, message.direction);
      } else if (message) {
        this.emitMessageUpdated(message.conversationId, message.id);
      }
      if (message) this.emitConversationUpdated(message.conversationId);

      return this.presentPixSendResult(updated, true, false);
    } catch (error) {
      const remoteOutcomeUnknown = Boolean(targetConversation) && providerAttempted;
      try {
        let updated;
        const failureData = {
          status: 'FAILED' as const,
          ...(targetConversation
            ? {
                errorCode: remoteOutcomeUnknown
                  ? chatPixRemoteOutcomeUnknownCode
                  : chatPixPreSendFailedCode,
              }
            : {}),
          errorMessage: remoteOutcomeUnknown
            ? chatPixRemoteOutcomeUnknownMessage
            : this.sanitizeError(error),
        };
        if (providerAttemptActivated && providerAttemptCode && targetConversation) {
          const scope = this.chatPixDispatchScope(targetConversation.id, paymentIntentId);
          updated = await this.prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
            const failed = await tx.messageDispatch.updateMany({
              where: {
                id: dispatch.id,
                status: 'PROCESSING',
                errorCode: providerAttemptCode,
              },
              data: failureData,
            });
            const current = await tx.messageDispatch.findUnique({
              where: { id: dispatch.id },
              include: { client: true, whatsAppConnection: true },
            });
            if (failed.count !== 1 && !current) {
              throw new ConflictException(
                'Dispatch PIX desapareceu durante a finalizacao da falha.',
              );
            }
            return current;
          });
        } else {
          updated = await this.prisma.messageDispatch.update({
            where: { id: dispatch.id },
            data: failureData,
            include: { client: true, whatsAppConnection: true },
          });
        }

        return this.presentPixSendResult(updated ?? dispatch, false);
      } catch (persistenceError) {
        if (remoteOutcomeUnknown) {
          return this.presentPixSendResult(
            dispatch,
            false,
            true,
            chatPixRemoteOutcomeUnknownMessage,
          );
        }
        throw persistenceError;
      }
    }
  }

  async previewPixPaymentIntentForConversation(paymentIntentId: string, conversationId: string) {
    const conversation = await this.loadPixTargetConversation(conversationId);
    const intent = await this.loadPixPaymentIntent(paymentIntentId);
    this.validatePixIntentForWhatsApp(intent);
    const financialContext = await this.buildPixWhatsAppContext(intent);
    const context = this.retargetPixWhatsAppContext(financialContext, conversation, {
      conversationId,
      requestId: randomUUID(),
    });
    const template = this.buildPixDeliveryTemplate(context, intent);

    return {
      conversation: {
        id: conversation.id,
        displayName: conversation.contactName ?? conversation.client?.name ?? conversation.phone,
        phoneMasked: this.maskPhone(context.phone),
      },
      holder: {
        id: context.client?.id ?? null,
        name:
          context.kind === 'MANUAL_CHARGE'
            ? (context.receivable.payerName ?? context.client?.name ?? 'Pagador avulso')
            : context.client.name,
      },
      receivable: {
        id: context.kind === 'GROUPED' ? null : context.receivable.id,
        description:
          context.kind === 'GROUPED' ? context.description : context.receivable.description,
        dueDate: context.kind === 'GROUPED' ? null : formatBusinessDate(context.receivable.dueDate),
      },
      paymentIntent: {
        id: intent.id,
        amount: intent.amount.toString(),
        expiresAt: intent.expiresAt,
        provider: intent.provider,
        status: intent.status,
      },
      message: {
        title: template.title,
        body: template.body,
        buttonLabel: template.button.buttonParamsJson.display_text ?? 'Copiar Chave PIX',
      },
      lastDispatch: await this.findConversationPixDispatchState(conversationId, paymentIntentId),
    };
  }

  async resolveConversationPixDispatch(
    paymentIntentId: string,
    dispatchId: string,
    actorUserId: string,
    dto: ResolvePixWhatsAppDispatchDto,
  ) {
    const conversation = await this.loadPixTargetConversation(dto.conversationId);
    const scope = this.chatPixDispatchScope(conversation.id, paymentIntentId);

    const resolved = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
      const dispatch = await tx.messageDispatch.findUnique({ where: { id: dispatchId } });
      if (!dispatch || !dispatch.requestId.startsWith(scope)) {
        throw new NotFoundException('Envio PIX da conversa nao encontrado.');
      }

      const isRemoteUnknown =
        dispatch.status === 'FAILED' && dispatch.errorCode === chatPixRemoteOutcomeUnknownCode;
      const isUnfinishedAttempt = dispatch.status === 'PENDING' || dispatch.status === 'PROCESSING';
      if (!isRemoteUnknown && !isUnfinishedAttempt) {
        throw new ConflictException(
          'Somente envio remoto incerto ou tentativa sem atividade pode ser resolvido.',
        );
      }

      const providerMayHaveBeenCalled =
        isRemoteUnknown ||
        dispatch.status === 'PROCESSING' ||
        dispatch.errorCode?.startsWith(chatPixProviderAttemptCodePrefix) === true;
      const provenPreProvider =
        dispatch.status === 'PENDING' &&
        dispatch.errorCode === chatPixPreProviderReservedCode &&
        !providerMayHaveBeenCalled;
      if (
        dto.resolution === PixWhatsAppUncertainResolution.CONFIRMED_NOT_SENT &&
        !provenPreProvider
      ) {
        throw new ConflictException(
          'Nao ha evidencia remota conclusiva de nao entrega. O envio permanece bloqueado.',
        );
      }
      if (
        dto.resolution === PixWhatsAppUncertainResolution.CONFIRMED_SENT &&
        !providerMayHaveBeenCalled
      ) {
        throw new ConflictException(
          'Tentativa comprovadamente anterior ao provider nao pode ser confirmada como enviada.',
        );
      }

      const next =
        dto.resolution === PixWhatsAppUncertainResolution.CONFIRMED_NOT_SENT
          ? {
              status: 'CANCELED' as const,
              errorCode: chatPixResolvedNotSentCode,
              errorMessage: `Nao enviado confirmado pelo operador: ${dto.justification}`,
            }
          : dto.resolution === PixWhatsAppUncertainResolution.CONFIRMED_SENT
            ? {
                status: 'IGNORED' as const,
                errorCode: chatPixResolvedConfirmedSentCode,
                errorMessage: `Envio remoto confirmado pelo operador: ${dto.justification}`,
              }
            : {
                status: 'FAILED' as const,
                errorCode: chatPixRemoteOutcomeUnknownCode,
                errorMessage: `${chatPixRemoteOutcomeUnknownMessage} ${dto.justification}`,
              };
      const updated = await tx.messageDispatch.update({
        where: { id: dispatch.id },
        data: next,
      });

      if (!dispatch.clientId) {
        throw new ConflictException('Envio PIX sem cliente para auditoria da resolucao.');
      }
      await tx.clientEvent.create({
        data: {
          clientId: dispatch.clientId,
          type: 'STATUS_CHANGED',
          title: 'Resultado de envio PIX revisado.',
          description: dto.justification,
          createdByUserId: actorUserId,
          metadata: {
            action: 'CHAT_PIX_UNCERTAIN_RESOLUTION',
            resolution: dto.resolution,
            messageDispatchId: dispatch.id,
            paymentIntentId,
            conversationId: conversation.id,
            previousStatus: dispatch.status,
            previousErrorCode: dispatch.errorCode,
            nextStatus: updated.status,
            nextErrorCode: updated.errorCode,
          },
        },
      });
      return updated;
    });

    return this.presentConversationPixDispatchState(resolved);
  }

  async authorizeConversationPixResend(
    paymentIntentId: string,
    dispatchId: string,
    actorUserId: string,
    dto: AuthorizePixWhatsAppResendDto,
  ) {
    if (!dto.confirmed) {
      throw new BadRequestException('Confirmacao explicita de reenvio e obrigatoria.');
    }
    const conversation = await this.loadPixTargetConversation(dto.conversationId);
    const intent = await this.loadPixPaymentIntent(paymentIntentId);
    this.validatePixIntentForWhatsApp(intent);
    const context = this.retargetPixWhatsAppContext(
      await this.buildPixWhatsAppContext(intent),
      conversation,
      { conversationId: conversation.id, requestId: randomUUID() },
    );
    if (!context.clientEventClientId) {
      throw new ConflictException('Envio PIX sem cliente para auditoria do reenvio.');
    }
    const auditClientId = context.clientEventClientId;
    const scope = this.chatPixDispatchScope(conversation.id, paymentIntentId);

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
      const prior = await tx.messageDispatch.findUnique({ where: { id: dispatchId } });
      const priorIsConfirmedSent =
        prior?.status === 'SENT' ||
        (prior?.status === 'IGNORED' && prior.errorCode === chatPixResolvedConfirmedSentCode);
      if (!prior || !prior.requestId.startsWith(scope) || !priorIsConfirmedSent) {
        throw new ConflictException('Somente envio PIX confirmado como SENT pode ser reenviado.');
      }
      const laterBlocker = await tx.messageDispatch.findFirst({
        where: {
          requestId: { startsWith: scope },
          createdAt: { gt: prior.createdAt },
          OR: [
            { status: { in: ['PENDING', 'PROCESSING', 'SENT'] } },
            { status: 'FAILED', errorCode: chatPixRemoteOutcomeUnknownCode },
            { status: 'IGNORED', errorCode: chatPixResolvedConfirmedSentCode },
          ],
        },
        select: { id: true },
      });
      if (laterBlocker) {
        throw new ConflictException('Existe envio posterior ou resultado incerto para este PIX.');
      }

      const authorization: ChatPixResendAuthorization = {
        version: 1,
        jti: randomUUID(),
        actorUserId,
        conversationId: conversation.id,
        paymentIntentId,
        priorDispatchId: prior.id,
        expiresAt: new Date(Date.now() + chatPixResendAuthorizationTtlMs).toISOString(),
      };
      await tx.clientEvent.create({
        data: {
          clientId: auditClientId,
          type: 'STATUS_CHANGED',
          title: 'Reenvio PIX autorizado.',
          description: dto.justification,
          createdByUserId: actorUserId,
          metadata: {
            action: 'CHAT_PIX_RESEND_AUTHORIZED',
            authorizationId: authorization.jti,
            priorDispatchId: prior.id,
            paymentIntentId,
            conversationId: conversation.id,
            expiresAt: authorization.expiresAt,
          },
        },
      });

      return {
        authorization: this.encryption.encrypt(JSON.stringify(authorization)),
        expiresAt: authorization.expiresAt,
        priorDispatchId: prior.id,
      };
    });
  }

  private async loadPixTargetConversation(id: string) {
    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: { id },
      include: { client: true, whatsAppConnection: true },
    });

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    await this.assertConversationIsCurrentOutboundTarget(conversation.id, this.prisma, false);
    const recipient = this.resolveWhatsAppOutboundRecipient(conversation, 'MANUAL_PIX');
    this.assertLinkedClientIdentity(conversation, recipient.e164, recipient.kind);

    if (
      conversation.whatsAppConnection.status !== 'CONNECTED' ||
      !conversation.whatsAppConnection.connected ||
      !conversation.whatsAppConnection.loggedIn
    ) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
    }

    return conversation;
  }

  private retargetPixWhatsAppContext(
    context: PixWhatsAppContext,
    conversation: Awaited<ReturnType<WhatsAppService['loadPixTargetConversation']>>,
    dto: SendPaymentIntentWhatsAppDto,
  ): PixWhatsAppContext {
    if (!dto.requestId) {
      throw new BadRequestException('requestId e obrigatorio para enviar PIX a uma conversa.');
    }

    const recipient = this.resolveWhatsAppOutboundRecipient(conversation, 'MANUAL_PIX');
    const identity = normalizePhone(recipient.e164);
    const international = recipient.kind === 'INTERNATIONAL_MANUAL_PIX_ALLOWED';
    const country = identity.status === 'valid' ? identity.country : null;
    const additionalMessage = dto.additionalMessage?.trim();

    return {
      ...context,
      phone: recipient.digits,
      isInternational: international,
      deliveryMode:
        international && !this.internationalPixButtonsEnabledForCountry(country)
          ? 'TEXT'
          : 'BUTTONS',
      targetConversationId: conversation.id,
      ...(additionalMessage ? { additionalMessage } : {}),
      metadata: {
        ...context.metadata,
        targetConversationId: conversation.id,
        targetConversationClientId: conversation.clientId,
        destinationMode: 'CURRENT_CONVERSATION',
      },
    };
  }

  private buildPixDeliveryTemplate(
    context: PixWhatsAppContext,
    intent: PixPaymentIntentForWhatsApp,
  ) {
    const baseTemplate = buildPixWhatsAppTemplate({
      amount: intent.amount,
      pixCopyPaste: intent.pixCopyPaste ?? '',
      context: context.kind,
      ...(context.kind === 'MANUAL_CHARGE'
        ? {
            payerName: context.receivable.payerName ?? undefined,
            description: context.receivable.description,
            dueDate: this.formatDisplayDate(context.receivable.dueDate),
            expiresAt: intent.expiresAt ? this.formatDisplayDate(intent.expiresAt) : null,
          }
        : {}),
      ...(context.kind === 'GROUPED'
        ? { itemCount: context.dispatchItems.length, items: context.templateItems }
        : {}),
    });
    const template = context.additionalMessage
      ? { ...baseTemplate, body: `${baseTemplate.body}\n\n${context.additionalMessage}` }
      : baseTemplate;

    return context.deliveryMode === 'TEXT'
      ? {
          ...template,
          body: `${template.body}\n\nPIX copia e cola:\n${intent.pixCopyPaste ?? ''}`,
        }
      : template;
  }

  async listMessages() {
    const messages = await this.prisma.messageDispatch.findMany({
      include: { client: true, whatsAppConnection: true },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    return messages.map((message) => this.presentDispatch(message));
  }

  async listConversations(query: ListWhatsAppConversationsDto) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, pageSizeLimit);
    const where = this.buildConversationWhere(query);

    if (query.labelId) {
      const label = await this.prisma.whatsAppConversationLabel.findUnique({
        where: { id: query.labelId },
        select: { whatsAppConnectionId: true },
      });
      if (!label) throw new NotFoundException('Etiqueta WhatsApp nao encontrada.');
      if (query.whatsAppConnectionId && query.whatsAppConnectionId !== label.whatsAppConnectionId) {
        throw new BadRequestException('A etiqueta nao pertence a conexao informada.');
      }
      where.whatsAppConnectionId = label.whatsAppConnectionId;
      where.labelAssignments = { some: { labelId: query.labelId } };
    }

    const conversationInclude = {
      client: {
        select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
      },
      whatsAppConnection: {
        select: { name: true, providerInstanceName: true, providerUserId: true },
      },
      labelAssignments: {
        select: { label: { select: { id: true, name: true, color: true } } },
        orderBy: { label: { name: 'asc' as const } },
      },
      attendances: {
        where: { status: { in: ['PENDING', 'IN_PROGRESS'] as const } },
        select: {
          id: true,
          status: true,
          openedAt: true,
          firstAgentReplyAt: true,
          inboundMessagesCount: true,
          outboundMessagesCount: true,
        },
        orderBy: { openedAt: 'desc' as const },
        take: 1,
      },
      autoReplyExecutions: {
        where: { status: 'SENT' as const, sentAt: { not: null } },
        select: { id: true, sentAt: true, config: { select: { mode: true } } },
        orderBy: { sentAt: 'desc' as const },
        take: 1,
      },
      predecessorPreparation: {
        select: {
          id: true,
          status: true,
          targetConnectionId: true,
          successorConversationId: true,
        },
      },
    } satisfies Prisma.WhatsAppConversationInclude;

    const [items, total, totalUnreadConversations, unreadMessages] = await this.prisma.$transaction(
      [
        this.prisma.whatsAppConversation.findMany({
          where,
          include: conversationInclude,
          orderBy: [
            { lastMessageAt: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
            { id: 'desc' },
          ],
          skip: (page - 1) * limit,
          take: limit,
        }),
        this.prisma.whatsAppConversation.count({ where }),
        this.prisma.whatsAppConversation.count({
          where: { ...where, unreadCount: { gt: 0 } },
        }),
        this.prisma.whatsAppConversation.aggregate({
          where,
          _sum: { unreadCount: true },
        }),
      ],
    );

    return {
      items: items.map((conversation) => this.presentConversation(conversation)),
      pagination: this.presentLimitPagination(page, limit, total),
      summary: {
        totalUnreadConversations,
        totalUnreadMessages: unreadMessages._sum.unreadCount ?? 0,
      },
    };
  }

  async getConversation(id: string) {
    const conversation = await this.findConversationForRead(id);

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    return this.presentConversation(conversation);
  }

  async reconcileConversationContinuities(
    dto: ReconcileWhatsAppConversationContinuityDto,
    actorUserId: string,
  ) {
    const connection = await this.prisma.whatsAppConnection.findUnique({
      where: { id: dto.successorConnectionId },
      select: { id: true, status: true, connected: true, loggedIn: true },
    });

    if (!connection) throw new NotFoundException('Conexao WhatsApp sucessora nao encontrada.');
    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('A conexao WhatsApp sucessora nao esta operacional.');
    }

    const successors = await this.prisma.whatsAppConversation.findMany({
      where: {
        whatsAppConnectionId: connection.id,
      },
      select: { id: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    const results: ConversationContinuityResult[] = [];

    for (const successor of successors) {
      const result = await this.prisma.$transaction((tx) =>
        this.reconcileConversationContinuityInTransaction(tx, {
          successorConversationId: successor.id,
          actorUserId,
          apply: dto.apply === true,
        }),
      );
      results.push(result);
    }

    return {
      successorConnectionId: connection.id,
      apply: dto.apply === true,
      summary: {
        scanned: results.length,
        eligible: results.filter((result) => result.status === 'ELIGIBLE').length,
        linked: results.filter((result) => result.status === 'LINKED').length,
        alreadyLinked: results.filter((result) => result.status === 'ALREADY_LINKED').length,
        noMatch: results.filter((result) => result.status === 'NO_MATCH').length,
        ambiguous: results.filter((result) => result.status === 'AMBIGUOUS').length,
      },
      results,
    };
  }

  async prepareConversationSuccessors(
    dto: PrepareWhatsAppConversationSuccessorsDto,
    actorUserId: string,
  ) {
    if (
      dto.apply === true &&
      this.config.get<string>('WHATSAPP_SUCCESSOR_PREPARATION_APPLY_ENABLED') !== 'true'
    ) {
      throw new ConflictException({
        code: 'WHATSAPP_SUCCESSOR_PREPARATION_APPLY_DISABLED',
        message: 'A preparacao com escrita exige habilitacao operacional explicita.',
      });
    }

    const predecessorIds = [...new Set(dto.predecessorConversationIds)];
    if (predecessorIds.length !== dto.predecessorConversationIds.length) {
      throw new BadRequestException('A lista de predecessoras contem IDs duplicados.');
    }
    if (dto.apply === true) {
      const configuredApplyPredecessors =
        this.config.get<string>('WHATSAPP_SUCCESSOR_PREPARATION_APPLY_PREDECESSOR_ALLOWLIST') ?? '';
      const allowedPredecessorIds = new Set(
        configuredApplyPredecessors
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
      );
      const blockedPredecessorConversationIds = predecessorIds.filter(
        (predecessorId) => !allowedPredecessorIds.has(predecessorId),
      );
      if (blockedPredecessorConversationIds.length > 0) {
        throw new ConflictException({
          code: 'WHATSAPP_SUCCESSOR_PREPARATION_APPLY_PREDECESSOR_NOT_ALLOWED',
          message: 'A preparacao com escrita contem predecessora nao autorizada.',
          blockedPredecessorConversationIds,
        });
      }
    }

    const targetConnection = await this.prisma.whatsAppConnection.findUnique({
      where: { id: dto.targetConnectionId },
      select: {
        id: true,
        name: true,
        provider: true,
        providerInstanceName: true,
        providerUserId: true,
        phone: true,
        status: true,
        connected: true,
        loggedIn: true,
      },
    });
    if (!targetConnection)
      throw new NotFoundException('Conexao WhatsApp sucessora nao encontrada.');
    if (
      targetConnection.status !== 'CONNECTED' ||
      !targetConnection.connected ||
      !targetConnection.loggedIn
    ) {
      throw new ConflictException('A conexao WhatsApp sucessora nao esta operacional.');
    }
    if (!this.normalizeBusinessWhatsAppIdentity(targetConnection.phone)) {
      throw new ConflictException('A identidade empresarial da conexao sucessora e invalida.');
    }

    let results: ConversationPreparationResult[];
    try {
      results = await this.prisma.$transaction(
        async (tx) => {
          const batchResults: ConversationPreparationResult[] = [];
          for (const predecessorConversationId of predecessorIds) {
            const result = await this.prepareConversationSuccessorInTransaction(tx, {
              predecessorConversationId,
              targetConnection,
              batchKey: dto.batchKey,
              actorUserId,
              apply: dto.apply === true,
            });
            if (
              dto.apply === true &&
              result.status !== 'PREPARED' &&
              result.status !== 'ALREADY_PREPARED'
            ) {
              throw new ConflictException({
                code: 'WHATSAPP_PREPARE_BATCH_BLOCKED',
                message: 'O lote foi interrompido antes de qualquer gravacao parcial.',
                blocked: result,
              });
            }
            batchResults.push(result);
          }
          return batchResults;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2002' || error.code === 'P2034')
      ) {
        throw new ConflictException({
          code: 'WHATSAPP_PREPARE_BATCH_CONCURRENT_CHANGE',
          message:
            'O lote foi interrompido por alteracao concorrente; execute o dry-run novamente.',
        });
      }
      throw error;
    }

    return {
      targetConnectionId: targetConnection.id,
      batchKey: dto.batchKey,
      apply: dto.apply === true,
      summary: {
        scanned: results.length,
        eligible: results.filter((item) => item.status === 'ELIGIBLE').length,
        prepared: results.filter((item) => item.status === 'PREPARED').length,
        alreadyPrepared: results.filter((item) => item.status === 'ALREADY_PREPARED').length,
        manualReview: results.filter((item) => item.status === 'MANUAL_REVIEW').length,
        conflicts: results.filter((item) => item.status === 'CONFLICT').length,
      },
      results,
    };
  }

  async cancelConversationSuccessorPreparation(id: string, reason: string, actorUserId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        let preparation = await tx.whatsAppConversationSuccessorPreparation.findUnique({
          where: { id },
          select: {
            id: true,
            status: true,
            successorConversationId: true,
          },
        });
        if (!preparation) throw new NotFoundException('Preparacao de continuidade nao encontrada.');
        if (preparation.status === 'CANCELLED') return preparation;
        if (preparation.status !== 'PREPARED' || !preparation.successorConversationId) {
          throw new ConflictException(
            'Somente uma sucessora vazia em PREPARED pode ser cancelada.',
          );
        }

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`manual-charge-conversation:${preparation.successorConversationId}`}, 0))`;

        preparation = await tx.whatsAppConversationSuccessorPreparation.findUnique({
          where: { id },
          select: {
            id: true,
            status: true,
            successorConversationId: true,
          },
        });
        if (!preparation) throw new NotFoundException('Preparacao de continuidade nao encontrada.');
        if (preparation.status === 'CANCELLED') return preparation;
        if (preparation.status !== 'PREPARED' || !preparation.successorConversationId) {
          throw new ConflictException(
            'Somente uma sucessora vazia em PREPARED pode ser cancelada.',
          );
        }

        const [messages, attendances, continuityLinks, manualChargeAttempts] = await Promise.all([
          tx.whatsAppMessage.count({
            where: { conversationId: preparation.successorConversationId },
          }),
          tx.whatsAppAttendance.count({
            where: { conversationId: preparation.successorConversationId },
          }),
          tx.whatsAppConversationContinuity.count({
            where: {
              OR: [
                { predecessorConversationId: preparation.successorConversationId },
                { successorConversationId: preparation.successorConversationId },
              ],
            },
          }),
          tx.manualChargeConversationAttempt.findMany({
            where: { conversationId: preparation.successorConversationId },
            select: {
              id: true,
              status: true,
              receivableId: true,
              payloadFingerprint: true,
            },
          }),
        ]);
        if (messages !== 0 || attendances !== 0 || continuityLinks !== 0) {
          throw new ConflictException(
            'A sucessora possui eventos reais e exige revisao manual; cancelamento automatico bloqueado.',
          );
        }
        const unsafeManualChargeAttempt = manualChargeAttempts.find(
          (attempt) =>
            attempt.status === 'CHARGE_CREATED' ||
            attempt.receivableId !== null ||
            attempt.payloadFingerprint !== null,
        );
        if (unsafeManualChargeAttempt) {
          throw new ConflictException(
            'A sucessora possui tentativa financeira iniciada e exige revisao manual.',
          );
        }

        const openDraftIds = manualChargeAttempts
          .filter((attempt) => attempt.status === 'DRAFT')
          .map((attempt) => attempt.id);
        if (openDraftIds.length > 0) {
          await tx.manualChargeConversationAttempt.updateMany({
            where: { id: { in: openDraftIds } },
            data: { status: 'CLOSED', closedAt: new Date() },
          });
          await tx.manualChargeConversationAttemptEvent.createMany({
            data: openDraftIds.map((attemptId) => ({
              attemptId,
              actorUserId,
              type: 'NEXT_ATTEMPT_AUTHORIZED' as const,
              metadata: {
                action: 'DRAFT_DISCARDED_SUCCESSOR_CANCELLED',
                preparationId: preparation.id,
                reason: reason.trim(),
              },
            })),
          });
        }

        const cancelled = await tx.whatsAppConversationSuccessorPreparation.update({
          where: { id },
          data: {
            status: 'CANCELLED',
            cancelledAt: new Date(),
            failureReason: reason.trim(),
          },
        });
        await tx.whatsAppConversation.delete({
          where: { id: preparation.successorConversationId },
        });

        return {
          ...cancelled,
          successorConversationId: null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async listConversationLabels(connectionId: string) {
    await this.requireWhatsAppConnection(connectionId);
    return this.prisma.whatsAppConversationLabel.findMany({
      where: { whatsAppConnectionId: connectionId },
      select: {
        id: true,
        whatsAppConnectionId: true,
        name: true,
        color: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { assignments: true } },
      },
      orderBy: [{ normalizedName: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async createConversationLabel(connectionId: string, dto: CreateWhatsAppConversationLabelDto) {
    await this.requireWhatsAppConnection(connectionId);
    const name = this.normalizeConversationLabelDisplayName(dto.name);
    try {
      return await this.prisma.whatsAppConversationLabel.create({
        data: {
          whatsAppConnectionId: connectionId,
          name,
          normalizedName: this.normalizeConversationLabelName(name),
          color: dto.color,
        },
        select: {
          id: true,
          whatsAppConnectionId: true,
          name: true,
          color: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { assignments: true } },
        },
      });
    } catch (error) {
      this.throwConversationLabelWriteError(error);
    }
  }

  async updateConversationLabel(
    connectionId: string,
    labelId: string,
    dto: UpdateWhatsAppConversationLabelDto,
  ) {
    const current = await this.requireConversationLabel(connectionId, labelId);
    if (dto.name === undefined && dto.color === undefined) {
      throw new BadRequestException('Informe nome ou cor para atualizar a etiqueta.');
    }
    const name =
      dto.name === undefined ? current.name : this.normalizeConversationLabelDisplayName(dto.name);
    try {
      const updated = await this.prisma.whatsAppConversationLabel.update({
        where: { id: labelId },
        data: {
          ...(dto.name === undefined
            ? {}
            : { name, normalizedName: this.normalizeConversationLabelName(name) }),
          ...(dto.color === undefined ? {} : { color: dto.color }),
        },
        select: {
          id: true,
          whatsAppConnectionId: true,
          name: true,
          color: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { assignments: true } },
        },
      });
      await this.emitLabelConversationUpdates(labelId);
      return updated;
    } catch (error) {
      this.throwConversationLabelWriteError(error);
    }
  }

  async deleteConversationLabel(connectionId: string, labelId: string) {
    const label = await this.requireConversationLabel(connectionId, labelId);
    const affected = await this.prisma.whatsAppConversationLabelAssignment.findMany({
      where: { labelId },
      select: { conversationId: true },
    });
    await this.prisma.whatsAppConversationLabel.delete({ where: { id: labelId } });
    for (const assignment of affected) this.emitConversationUpdated(assignment.conversationId);
    return { deleted: true, id: label.id };
  }

  async setConversationLabels(conversationId: string, dto: SetWhatsAppConversationLabelsDto) {
    const labelIds = [...new Set(dto.labelIds)];
    const updated = await this.prisma.$transaction(async (tx) => {
      const conversation = await tx.whatsAppConversation.findUnique({
        where: { id: conversationId },
        select: { id: true, whatsAppConnectionId: true },
      });
      if (!conversation) throw new NotFoundException('Conversa WhatsApp nao encontrada.');

      const labels = labelIds.length
        ? await tx.whatsAppConversationLabel.findMany({
            where: { id: { in: labelIds } },
            select: { id: true, whatsAppConnectionId: true },
          })
        : [];
      if (labels.length !== labelIds.length) {
        throw new BadRequestException('Uma ou mais etiquetas nao existem.');
      }
      if (
        labels.some((label) => label.whatsAppConnectionId !== conversation.whatsAppConnectionId)
      ) {
        throw new BadRequestException('Todas as etiquetas devem pertencer a conexao da conversa.');
      }

      await tx.whatsAppConversationLabelAssignment.deleteMany({
        where: {
          conversationId,
          ...(labelIds.length ? { labelId: { notIn: labelIds } } : {}),
        },
      });
      if (labelIds.length) {
        await tx.whatsAppConversationLabelAssignment.createMany({
          data: labelIds.map((labelId) => ({ conversationId, labelId })),
          skipDuplicates: true,
        });
      }
      return tx.whatsAppConversation.findUniqueOrThrow({
        where: { id: conversationId },
        include: {
          client: {
            select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
          },
          whatsAppConnection: {
            select: { name: true, providerInstanceName: true, providerUserId: true },
          },
          labelAssignments: {
            select: { label: { select: { id: true, name: true, color: true } } },
            orderBy: { label: { name: 'asc' } },
          },
        },
      });
    });
    this.emitConversationUpdated(conversationId);
    return this.presentConversation(updated);
  }

  async getConversationAvatar(id: string): Promise<WhatsAppConversationAvatarResponse> {
    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: { id },
      include: { whatsAppConnection: true },
    });

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    const canonicalIdentity = conversation.phoneE164
      ? normalizePhone(conversation.phoneE164)
      : null;
    const phone =
      canonicalIdentity?.status === 'valid'
        ? canonicalIdentity.digits
        : this.tryNormalizePhone(conversation.phoneNormalized);

    if (!phone) {
      return { available: false, url: null };
    }

    const cacheKey = this.avatarCacheKey(conversation.whatsAppConnectionId, phone);
    const nowMs = Date.now();
    const cached = this.avatarCache.get(cacheKey);

    if (cached && cached.expiresAt > nowMs) {
      return this.presentAvatarResult(cached);
    }

    if (cached) {
      this.avatarCache.delete(cacheKey);
    }

    const result = await this.getConversationAvatarFromProvider(
      cacheKey,
      conversation.whatsAppConnection,
      phone,
    );

    return this.presentAvatarResult(result);
  }

  async listConversationMessages(id: string, query: ListWhatsAppConversationMessagesDto) {
    const exists = await this.prisma.whatsAppConversation.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    const historyIds = await this.resolveConversationHistoryIds(id);

    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, pageSizeLimit);
    const where: Prisma.WhatsAppMessageWhereInput = {
      conversationId: historyIds.length === 1 ? id : { in: historyIds },
    };
    const hasCursorInput = Boolean(query.beforeCreatedAt || query.beforeId);

    if (hasCursorInput) {
      if (!query.beforeCreatedAt || !query.beforeId) {
        throw new BadRequestException('Cursor de mensagens WhatsApp incompleto.');
      }
      const cursorCreatedAt = new Date(query.beforeCreatedAt);
      if (Number.isNaN(cursorCreatedAt.getTime())) {
        throw new BadRequestException('Cursor de mensagens WhatsApp invalido.');
      }
      const items = await this.prisma.whatsAppMessage.findMany({
        where: {
          ...where,
          OR: [
            { createdAt: { lt: cursorCreatedAt } },
            { createdAt: cursorCreatedAt, id: { lt: query.beforeId } },
          ],
        },
        include: whatsappMessageReplyInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      });
      const pageItems = items.slice(0, limit);
      const hasMore = items.length > limit;

      return {
        items: [...pageItems]
          .reverse()
          .map((message) => this.presentConversationMessage(message, id)),
        pagination: {
          page,
          limit,
          total: null,
          totalPages: null,
          hasMore,
          nextPage: null,
          nextCursor: this.presentMessageCursor(pageItems, hasMore),
        },
      };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.whatsAppMessage.findMany({
        where,
        include: whatsappMessageReplyInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.whatsAppMessage.count({ where }),
    ]);

    return {
      items: [...items].reverse().map((message) => this.presentConversationMessage(message, id)),
      pagination: {
        ...this.presentLimitPagination(page, limit, total),
        nextCursor: this.presentMessageCursor(items, page * limit < total),
      },
    };
  }

  async searchConversationMessages(query: SearchWhatsAppMessagesDto) {
    const q = query.q.trim();

    if (q.length < messageSearchMinLength) {
      throw new BadRequestException('Informe ao menos 2 caracteres para buscar mensagens.');
    }

    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, pageSizeLimit);
    const historyIds = query.conversationId
      ? await this.resolveConversationHistoryIds(query.conversationId)
      : null;
    const activeConversation = query.conversationId
      ? await this.findConversationForRead(query.conversationId)
      : null;
    const where: Prisma.WhatsAppMessageWhereInput = {
      ...(historyIds
        ? {
            conversationId:
              historyIds.length === 1 && query.conversationId
                ? query.conversationId
                : { in: historyIds },
          }
        : {}),
      type: 'TEXT',
      deletedAt: null,
      deletedForEveryone: false,
      text: { not: null, contains: q, mode: 'insensitive' },
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.whatsAppMessage.findMany({
        where,
        include: {
          ...whatsappMessageReplyInclude,
          conversation: {
            include: {
              client: {
                select: {
                  id: true,
                  name: true,
                  phone: true,
                  phoneNormalized: true,
                  phoneE164: true,
                },
              },
              whatsAppConnection: {
                select: { name: true, providerInstanceName: true, providerUserId: true },
              },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.whatsAppMessage.count({ where }),
    ]);

    return {
      items: items.map((message) =>
        this.presentConversationMessageSearchResult(
          message,
          q,
          activeConversation ?? undefined,
          query.conversationId,
        ),
      ),
      pagination: this.presentLimitPagination(page, limit, total),
    };
  }

  async getConversationMessagesAround(
    conversationId: string,
    messageId: string,
    query: WhatsAppMessageContextDto,
  ) {
    const limit = Math.min(query.limit ?? 15, pageSizeLimit);
    const historyIds = await this.resolveConversationHistoryIds(conversationId);
    const historyConversationFilter = historyIds.length === 1 ? conversationId : { in: historyIds };
    const target = await this.prisma.whatsAppMessage.findFirst({
      where: { id: messageId, conversationId: historyConversationFilter },
      include: whatsappMessageReplyInclude,
    });

    if (!target) {
      throw new NotFoundException('Mensagem WhatsApp nao encontrada nesta conversa.');
    }

    const [olderWithExtra, newerWithExtra] = await this.prisma.$transaction([
      this.prisma.whatsAppMessage.findMany({
        where: {
          conversationId: historyConversationFilter,
          OR: [
            { createdAt: { lt: target.createdAt } },
            { createdAt: target.createdAt, id: { lt: target.id } },
          ],
        },
        include: whatsappMessageReplyInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      }),
      this.prisma.whatsAppMessage.findMany({
        where: {
          conversationId: historyConversationFilter,
          OR: [
            { createdAt: { gt: target.createdAt } },
            { createdAt: target.createdAt, id: { gt: target.id } },
          ],
        },
        include: whatsappMessageReplyInclude,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
      }),
    ]);

    const older = olderWithExtra.slice(0, limit);
    const newer = newerWithExtra.slice(0, limit);
    const items = [...older].reverse().concat(target, newer);

    return {
      targetId: target.id,
      items: items.map((message) => this.presentConversationMessage(message, conversationId)),
      pagination: {
        page: 1,
        limit,
        total: null,
        totalPages: null,
        hasMore: olderWithExtra.length > limit,
        hasOlder: olderWithExtra.length > limit,
        hasNewer: newerWithExtra.length > limit,
        nextPage: null,
        nextCursor: this.presentMessageCursor(older, olderWithExtra.length > limit),
      },
    };
  }

  async downloadConversationMessageMedia(
    conversationId: string,
    messageId: string,
  ): Promise<DownloadedConversationMedia> {
    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: { id: conversationId },
      include: { whatsAppConnection: true },
    });

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    const message = await this.prisma.whatsAppMessage.findUnique({ where: { id: messageId } });

    if (!message) {
      throw new NotFoundException('Mensagem WhatsApp nao encontrada.');
    }

    const historyIds = await this.resolveConversationHistoryIds(conversation.id);
    if (!historyIds.includes(message.conversationId)) {
      throw new BadRequestException({
        code: 'MESSAGE_CONVERSATION_MISMATCH',
        message: 'Mensagem nao pertence a conversa informada.',
      });
    }

    if (message.deletedAt || message.deletedForEveryone) {
      throw new BadRequestException({
        code: 'MESSAGE_DELETED',
        message: 'Midia indisponivel para mensagem apagada.',
      });
    }

    const sourceConversation =
      message.conversationId === conversation.id
        ? conversation
        : await this.prisma.whatsAppConversation.findUnique({
            where: { id: message.conversationId },
            include: { whatsAppConnection: true },
          });
    if (!sourceConversation) {
      throw new NotFoundException('Conversa de origem da mensagem nao encontrada.');
    }

    const type = this.supportedDownloadMediaType(message.type);

    if (!type) {
      throw new BadRequestException({
        code: 'MEDIA_NOT_AVAILABLE',
        message: 'Mensagem nao possui midia suportada para download.',
      });
    }

    const localMedia = this.localMediaFromRawMetadata(message.rawMetadata, type);

    if (localMedia) {
      const buffer = await this.mediaStorage.read(localMedia.storageKey);

      if (buffer) {
        if (buffer.length > this.conversationMediaMaxBytesForType(type)) {
          throw new PayloadTooLargeException({
            code: 'MEDIA_TOO_LARGE',
            message: 'Midia excede o limite interno do CRM.',
          });
        }

        return {
          buffer,
          contentLength: buffer.length,
          disposition: type === 'DOCUMENT' ? 'attachment' : 'inline',
          fileName: this.downloadFileName(message, localMedia.mimeType),
          mimetype: localMedia.mimeType,
        };
      }
    }

    const mediaDownload = this.mediaDownloadFromRawMetadata(message.rawMetadata, type);

    if (mediaDownload) {
      return this.downloadConversationMessageProviderMedia(
        sourceConversation,
        message,
        type,
        mediaDownload,
      );
    }

    throw new BadRequestException({
      code: 'MEDIA_NOT_AVAILABLE',
      message: 'Midia indisponivel para mensagens antigas ou sem metadados completos.',
    });
  }

  async saveConversationStickerMessage(messageId: string) {
    const message = await this.prisma.whatsAppMessage.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        conversationId: true,
        type: true,
        deletedAt: true,
        deletedForEveryone: true,
      },
    });

    if (!message) {
      throw new NotFoundException('Mensagem WhatsApp nao encontrada.');
    }

    if (message.type !== 'STICKER') {
      throw new BadRequestException({
        code: 'WHATSAPP_SAVED_STICKER_INVALID_MESSAGE_TYPE',
        message: 'Somente mensagens de figurinha podem ser salvas.',
      });
    }

    if (message.deletedAt || message.deletedForEveryone) {
      throw new BadRequestException({
        code: 'WHATSAPP_SAVED_STICKER_MESSAGE_DELETED',
        message: 'Nao e possivel salvar figurinha de mensagem apagada.',
      });
    }

    const media = await this.downloadConversationMessageMedia(message.conversationId, message.id);
    const mimeType = this.normalizeMediaMimeType(media.mimetype);

    if (mimeType !== 'image/webp') {
      throw new BadRequestException({
        code: 'WHATSAPP_SAVED_STICKER_MIME_UNSUPPORTED',
        message: 'Nesta versao, a biblioteca salva apenas figurinhas WEBP.',
      });
    }

    if (!this.isWebpBuffer(media.buffer)) {
      throw new BadRequestException({
        code: 'WHATSAPP_SAVED_STICKER_CONTENT_INVALID',
        message: 'Figurinha WEBP invalida.',
      });
    }

    if (media.buffer.length > WhatsAppService.conversationMediaMaxBytes) {
      throw new PayloadTooLargeException({
        code: 'WHATSAPP_SAVED_STICKER_TOO_LARGE',
        message: 'Figurinha excede o limite de 10 MB permitido.',
      });
    }

    const sha256 = createHash('sha256').update(media.buffer).digest('hex');
    const existing = await this.prisma.whatsAppSavedSticker.findUnique({ where: { sha256 } });

    if (existing) {
      return { sticker: this.presentSavedSticker(existing), alreadyExisted: true };
    }

    const stored = await this.mediaStorage.storeSavedSticker({
      buffer: media.buffer,
      mimeType,
      sha256,
    });

    try {
      const sticker = await this.prisma.whatsAppSavedSticker.create({
        data: {
          mimeType,
          storageKey: stored.storageKey,
          sizeBytes: stored.sizeBytes,
          sha256,
          sourceMessageId: message.id,
        },
      });

      return { sticker: this.presentSavedSticker(sticker), alreadyExisted: false };
    } catch (error) {
      if (this.isPrismaUniqueConstraint(error)) {
        const duplicate = await this.prisma.whatsAppSavedSticker.findUnique({ where: { sha256 } });

        if (duplicate) {
          return { sticker: this.presentSavedSticker(duplicate), alreadyExisted: true };
        }
      }

      await this.deleteLocalMediaQuietly(stored.storageKey);
      throw error;
    }
  }

  async listSavedStickers() {
    const stickers = await this.prisma.whatsAppSavedSticker.findMany({
      orderBy: { createdAt: 'desc' },
    });

    return stickers.map((sticker) => this.presentSavedSticker(sticker));
  }

  async downloadSavedStickerMedia(id: string): Promise<DownloadedConversationMedia> {
    const sticker = await this.prisma.whatsAppSavedSticker.findUnique({ where: { id } });

    if (!sticker) {
      throw new NotFoundException('Figurinha salva nao encontrada.');
    }

    if (!this.mediaStorage.isSafeStorageKey(sticker.storageKey)) {
      throw new BadRequestException({
        code: 'WHATSAPP_SAVED_STICKER_STORAGE_INVALID',
        message: 'Referencia de midia invalida.',
      });
    }

    if (this.normalizeMediaMimeType(sticker.mimeType) !== 'image/webp') {
      throw new BadRequestException({
        code: 'WHATSAPP_SAVED_STICKER_MIME_UNSUPPORTED',
        message: 'Figurinha salva possui MIME nao suportado.',
      });
    }

    const buffer = await this.mediaStorage.read(sticker.storageKey);

    if (!buffer) {
      throw new NotFoundException('Arquivo da figurinha salva nao encontrado.');
    }

    if (buffer.length > WhatsAppService.conversationMediaMaxBytes) {
      throw new PayloadTooLargeException({
        code: 'WHATSAPP_SAVED_STICKER_TOO_LARGE',
        message: 'Figurinha excede o limite interno do CRM.',
      });
    }

    if (!this.isWebpBuffer(buffer)) {
      throw new BadRequestException({
        code: 'WHATSAPP_SAVED_STICKER_CONTENT_INVALID',
        message: 'Arquivo da figurinha salva e invalido.',
      });
    }

    return {
      buffer,
      contentLength: buffer.length,
      disposition: 'inline',
      fileName: `saved-sticker-${sticker.id}.webp`,
      mimetype: sticker.mimeType,
    };
  }

  async deleteSavedSticker(id: string) {
    const sticker = await this.prisma.whatsAppSavedSticker.findUnique({ where: { id } });

    if (!sticker) {
      throw new NotFoundException('Figurinha salva nao encontrada.');
    }

    await this.prisma.whatsAppSavedSticker.delete({ where: { id } });
    await this.deleteLocalMediaQuietly(sticker.storageKey);

    return { success: true };
  }

  async sendSavedSticker(
    conversationId: string,
    stickerId: string,
    input: { requestId?: string; replyToMessageId?: string },
  ) {
    const requestId = input.requestId?.trim();

    if (!requestId) {
      throw new BadRequestException('requestId obrigatorio.');
    }

    const media = await this.downloadSavedStickerMedia(stickerId);

    return this.sendConversationMediaMessage(conversationId, {
      file: {
        buffer: media.buffer,
        mimetype: media.mimetype,
        originalname: media.fileName,
        size: media.buffer.length,
      },
      requestId,
      ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
      mediaKind: 'STICKER',
    });
  }

  private async downloadConversationMessageProviderMedia(
    conversation: WhatsAppConversation & { whatsAppConnection: WhatsAppConnection },
    message: WhatsAppMessage,
    type: DownloadMediaType,
    mediaDownload: ConversationMediaDownload,
  ): Promise<DownloadedConversationMedia> {
    const expectedSize = message.mediaSizeBytes ?? mediaDownload.FileLength;
    const maxBytes = this.conversationMediaMaxBytesForType(type);

    if (expectedSize > maxBytes) {
      throw new PayloadTooLargeException({
        code: 'MEDIA_TOO_LARGE',
        message: 'Midia excede o limite interno do CRM.',
      });
    }

    const connection = conversation.whatsAppConnection;

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
    }

    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);
    const response = await this.downloadConversationMediaFromProvider(connection, instanceToken, {
      type,
      ...mediaDownload,
    });
    const parsed = this.parseProviderMediaDataUrl(response.dataUrl, maxBytes);
    const mimetype = response.mimetype || parsed.mimetype;

    if (mimetype !== parsed.mimetype) {
      throw new BadRequestException({
        code: 'INVALID_MEDIA_RESPONSE',
        message: 'Provider retornou midia com MIME inconsistente.',
      });
    }

    this.assertSafeConversationMediaMime(type, mimetype);

    if (parsed.buffer.length > maxBytes) {
      throw new PayloadTooLargeException({
        code: 'MEDIA_TOO_LARGE',
        message: 'Midia excede o limite interno do CRM.',
      });
    }

    return {
      buffer: parsed.buffer,
      contentLength: parsed.buffer.length,
      disposition: type === 'DOCUMENT' ? 'attachment' : 'inline',
      fileName: this.downloadFileName(message, mimetype),
      mimetype,
    };
  }

  async startConversation(dto: StartWhatsAppConversationDto, actorUserId: string) {
    const body = dto.body.trim();

    if (!body) {
      throw new BadRequestException('Mensagem obrigatoria.');
    }

    const connection = await this.requireUsableConnectionById(dto.whatsAppConnectionId);
    const client = dto.clientId
      ? await this.prisma.client.findUnique({
          where: { id: dto.clientId },
          select: {
            id: true,
            name: true,
            phone: true,
            phoneNormalized: true,
            phoneE164: true,
          },
        })
      : null;

    if (dto.clientId && !client) {
      throw new NotFoundException('Cliente nao encontrado.');
    }

    if (client && !client.phoneNormalized) {
      throw new BadRequestException('Cliente nao possui telefone valido para WhatsApp.');
    }

    const directPhone = client ? null : dto.phone?.trim();
    const directIdentity = directPhone?.startsWith('+') ? normalizePhone(directPhone) : null;
    const phoneRecipient = this.resolveWhatsAppOutboundRecipient(
      client ?? {
        phone: directPhone ?? null,
        phoneNormalized:
          directIdentity?.status === 'valid' ? directIdentity.digits : (directPhone ?? null),
        phoneE164: directIdentity?.status === 'valid' ? directIdentity.e164 : null,
      },
      'MANUAL_CONVERSATION_TEXT',
    );
    const phone = phoneRecipient.digits;
    const requestId = dto.requestId.trim();
    const existingMessage = await this.findConversationMessageByRequestId(connection.id, requestId);

    if (existingMessage) {
      const existingConversation = await this.findConversationForRead(
        existingMessage.conversationId,
      );

      if (!existingConversation) {
        throw new ConflictException('requestId ja existe, mas a conversa nao foi encontrada.');
      }

      if (
        existingConversation.whatsAppConnectionId !== connection.id ||
        existingConversation.phoneNormalized !== phone
      ) {
        throw new ConflictException('requestId ja foi usado em outro destino desta conexao.');
      }
      if (dto.clientId && existingConversation.clientId !== dto.clientId) {
        throw new ConflictException(
          'requestId ja foi usado para uma conversa vinculada a outro cliente.',
        );
      }

      return {
        conversation: this.presentConversation(existingConversation),
        message: this.presentConversationMessage(existingMessage),
        reusedConversation: true,
        clientLinked: false,
      };
    }

    const prepared = await this.findOrCreateConversationForStart({
      connection,
      client,
      phone,
      phoneE164: phoneRecipient.e164,
      actorUserId,
    });
    await this.tryReconcileConversationContinuity(this.prisma, prepared.conversation, actorUserId);
    const message = await this.sendConversationTextMessage(prepared.conversation.id, {
      body,
      requestId,
    });
    const conversation =
      (await this.findConversationForRead(prepared.conversation.id)) ?? prepared.conversation;

    return {
      conversation: this.presentConversation(conversation),
      message,
      reusedConversation: prepared.reusedConversation,
      clientLinked: prepared.clientLinked,
    };
  }

  async sendConversationTextMessage(
    id: string,
    dto: SendWhatsAppConversationMessageDto,
    forwardMetadata?: ForwardMessageMetadata,
    confirmedPreparationId?: string,
  ): Promise<ReturnType<WhatsAppService['presentConversationMessage']>> {
    if (dto.continueOnPreparedSuccessor && !confirmedPreparationId) {
      const preparation = await this.prisma.whatsAppConversationSuccessorPreparation.findFirst({
        where: { predecessorConversationId: id, status: 'PREPARED' },
        select: { id: true, successorConversationId: true },
      });
      if (!preparation?.successorConversationId) {
        throw new ConflictException({
          code: 'WHATSAPP_PREPARED_SUCCESSOR_NOT_FOUND',
          message: 'Nao existe sucessora preparada para esta conversa.',
        });
      }
      return this.sendConversationTextMessage(
        preparation.successorConversationId,
        { ...dto, continueOnPreparedSuccessor: false },
        forwardMetadata,
        preparation.id,
      );
    }

    const body = dto.body.trim();

    if (!body) {
      throw new BadRequestException('Mensagem obrigatoria.');
    }

    const requestId = dto.requestId?.trim() || randomUUID();
    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: { id },
      include: { whatsAppConnection: true, client: true },
    });

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    const successorPreparation =
      await this.prisma.whatsAppConversationSuccessorPreparation.findUnique({
        where: { successorConversationId: conversation.id },
        select: { id: true, status: true },
      });
    if (
      successorPreparation?.status === 'PREPARED' &&
      successorPreparation.id !== confirmedPreparationId
    ) {
      throw new ConflictException({
        code: 'WHATSAPP_PREPARED_SUCCESSOR_CONFIRMATION_REQUIRED',
        message: 'Confirme a continuidade antes de enviar pela conexao ativa.',
      });
    }

    await this.assertConversationIsCurrentOutboundTarget(
      conversation.id,
      this.prisma,
      Boolean(confirmedPreparationId),
    );

    const operation: WhatsAppOutboundOperation = dto.replyToMessageId
      ? 'MANUAL_CONVERSATION_ACTION'
      : 'MANUAL_CONVERSATION_TEXT';
    const recipient = this.resolveWhatsAppOutboundRecipient(conversation, operation);
    this.assertLinkedClientIdentity(conversation, recipient.e164, recipient.kind);
    const connection = conversation.whatsAppConnection;

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
    }

    const existing = await this.findConversationMessageByRequestId(connection.id, requestId);

    if (existing) {
      this.assertMessageBelongsToConversation(existing, conversation.id);
      if (confirmedPreparationId && existing.status === 'SENT') {
        await this.prisma.$transaction((tx) =>
          this.activatePreparedSuccessorInTransaction(tx, conversation.id, 'OUTBOUND_CONFIRMED'),
        );
      }
      return this.presentConversationMessage(existing);
    }

    const replyTarget = await this.resolveConversationReplyTarget(
      conversation,
      dto.replyToMessageId,
      recipient.digits,
    );
    const pendingResult = await this.createPendingConversationTextMessage(conversation, {
      body,
      requestId,
      replyTarget,
      ...(forwardMetadata ? { forwardMetadata } : {}),
    });
    if (!pendingResult.created) {
      return this.presentConversationMessage(pendingResult.message);
    }
    const pending = pendingResult.message;

    let latestConversation;
    let latestRecipient;
    try {
      latestConversation = await this.prisma.whatsAppConversation.findUnique({
        where: { id: conversation.id },
        include: { client: true, whatsAppConnection: true },
      });
      if (!latestConversation) {
        throw new NotFoundException('Conversa WhatsApp nao encontrada.');
      }
      latestRecipient = this.resolveWhatsAppOutboundRecipient(latestConversation, operation);
      this.assertLinkedClientIdentity(
        latestConversation,
        latestRecipient.e164,
        latestRecipient.kind,
      );
      if (
        latestConversation.whatsAppConnection.status !== 'CONNECTED' ||
        !latestConversation.whatsAppConnection.connected ||
        !latestConversation.whatsAppConnection.loggedIn
      ) {
        throw new ConflictException('Conexao WhatsApp da conversa nao esta mais operacional.');
      }
    } catch (error) {
      await this.failPendingConversationMessage(
        pending.id,
        conversation.id,
        'A identidade da conversa nao passou na revalidacao anterior ao envio.',
      );
      throw error;
    }
    if (
      latestRecipient.digits !== recipient.digits ||
      latestConversation.clientId !== conversation.clientId ||
      (latestConversation.clientId !== null &&
        latestConversation.client?.id !== latestConversation.clientId) ||
      latestConversation.whatsAppConnectionId !== connection.id
    ) {
      await this.failPendingConversationMessage(
        pending.id,
        conversation.id,
        'A identidade da conversa mudou antes do envio.',
      );
      throw new ConflictException({
        code: 'WHATSAPP_OUTBOUND_IDENTITY_CHANGED',
        message: 'A identidade da conversa mudou antes do envio. Tente novamente.',
      });
    }

    const latestConnection = latestConversation.whatsAppConnection;
    let latestReplyTarget: ResolvedWhatsAppReplyTarget | null;
    try {
      latestReplyTarget = await this.resolveConversationReplyTarget(
        latestConversation,
        dto.replyToMessageId,
        latestRecipient.digits,
      );
    } catch (error) {
      await this.failPendingConversationMessage(
        pending.id,
        conversation.id,
        'A mensagem citada nao passou na revalidacao anterior ao envio.',
      );
      throw error;
    }
    if (
      latestReplyTarget?.message.providerMessageId !== replyTarget?.message.providerMessageId ||
      latestReplyTarget?.message.id !== replyTarget?.message.id ||
      latestReplyTarget?.quotedText !== replyTarget?.quotedText
    ) {
      await this.failPendingConversationMessage(
        pending.id,
        conversation.id,
        'A mensagem citada mudou antes do envio.',
      );
      throw new ConflictException({
        code: 'WHATSAPP_REPLY_TARGET_CHANGED',
        message: 'A mensagem citada mudou antes do envio. Tente novamente.',
      });
    }
    try {
      await this.assertConversationIsCurrentOutboundTarget(
        conversation.id,
        this.prisma,
        Boolean(confirmedPreparationId),
      );
    } catch (error) {
      await this.failPendingConversationMessage(
        pending.id,
        conversation.id,
        'A conversa foi substituida antes do envio.',
      );
      throw error;
    }
    let result: { providerMessageId: string | null; sentAt?: Date | null };

    try {
      const instanceToken = this.encryption.decrypt(latestConnection.providerTokenEncrypted);
      result = await this.mapConnectionProviderError(latestConnection, () =>
        this.provider.sendText(instanceToken, {
          phone: latestRecipient.digits,
          body,
          requestId,
          ...(latestReplyTarget ? { reply: latestReplyTarget.providerReply } : {}),
        }),
      );
    } catch (error) {
      if (
        latestRecipient.kind !== 'BR_OPERATIONAL' &&
        error instanceof ServiceUnavailableException
      ) {
        return this.keepConversationMessagePendingAfterUncertainProviderResult({
          conversationId: conversation.id,
          error,
          messageId: pending.id,
          source: 'manual_outbound_send',
        });
      }
      const failed = await this.prisma.whatsAppMessage.update({
        where: { id: pending.id },
        data: {
          status: 'FAILED',
          failedAt: new Date(),
          rawMetadata: forwardMetadata
            ? this.rawMetadataWithError(
                pending.rawMetadata,
                this.sanitizeError(error),
                'manual_outbound_send',
              )
            : {
                source: 'manual_outbound_send',
                errorMessage: this.sanitizeError(error),
              },
        },
      });

      this.emitMessageUpdated(conversation.id, failed.id);
      return this.presentConversationMessage(failed);
    }

    await this.rememberConversationProviderConfirmation({
      messageId: pending.id,
      providerMessageId: result.providerMessageId,
      rawMetadata: pending.rawMetadata,
    });

    if (latestRecipient.kind !== 'BR_OPERATIONAL' && !result.providerMessageId) {
      return this.keepConversationMessagePendingAfterProviderSuccess({
        conversationId: conversation.id,
        error: new Error('Kirago confirmou a requisicao sem retornar providerMessageId.'),
        messageId: pending.id,
      });
    }

    const sentAt = result.sentAt ?? new Date();

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const message = await tx.whatsAppMessage.update({
          where: { id: pending.id },
          data: {
            status: 'SENT',
            providerMessageId: result.providerMessageId,
            sentAt,
            failedAt: null,
          },
        });

        await tx.whatsAppConversation.update({
          where: { id: conversation.id },
          data: {
            lastMessageAt: sentAt,
            lastMessagePreview: this.conversationLastMessagePreview('TEXT', { text: body }),
            needsManualFollowUp: false,
          },
        });

        await this.attendanceService?.recordManualOutboundMessage(tx, {
          conversationId: conversation.id,
          messageId: message.id,
          occurredAt: sentAt,
        });

        if (confirmedPreparationId) {
          await this.activatePreparedSuccessorInTransaction(
            tx,
            conversation.id,
            'OUTBOUND_CONFIRMED',
          );
        }

        return message;
      });

      this.emitMessageCreated(conversation.id, updated.id, updated.direction);
      this.emitConversationUpdated(conversation.id);
      return this.presentConversationMessage(updated);
    } catch (error) {
      return this.keepConversationMessagePendingAfterProviderSuccess({
        conversationId: conversation.id,
        error,
        messageId: pending.id,
      });
    }
  }

  async forwardConversationMessage(
    sourceConversationId: string,
    messageId: string,
    dto: ForwardWhatsAppConversationMessageDto,
  ) {
    if (sourceConversationId === dto.targetConversationId) {
      throw new BadRequestException({
        code: 'WHATSAPP_FORWARD_SAME_CONVERSATION',
        message: 'Escolha outra conversa para encaminhar.',
      });
    }

    const [sourceConversation, targetConversation, sourceMessage] = await Promise.all([
      this.prisma.whatsAppConversation.findUnique({ where: { id: sourceConversationId } }),
      this.prisma.whatsAppConversation.findUnique({
        where: { id: dto.targetConversationId },
        include: { whatsAppConnection: true },
      }),
      this.prisma.whatsAppMessage.findUnique({ where: { id: messageId } }),
    ]);

    if (!sourceConversation) {
      throw new NotFoundException('Conversa WhatsApp de origem nao encontrada.');
    }

    if (!sourceMessage) {
      throw new NotFoundException('Mensagem WhatsApp nao encontrada.');
    }

    if (sourceMessage.conversationId !== sourceConversation.id) {
      throw new BadRequestException({
        code: 'MESSAGE_CONVERSATION_MISMATCH',
        message: 'Mensagem nao pertence a conversa de origem.',
      });
    }

    if (sourceMessage.whatsAppConnectionId !== sourceConversation.whatsAppConnectionId) {
      throw new BadRequestException({
        code: 'WHATSAPP_FORWARD_SOURCE_CONNECTION_MISMATCH',
        message: 'Mensagem nao pertence a conexao WhatsApp da conversa de origem.',
      });
    }

    if (!targetConversation) {
      throw new NotFoundException('Conversa WhatsApp de destino nao encontrada.');
    }

    if (sourceConversation.whatsAppConnectionId !== targetConversation.whatsAppConnectionId) {
      throw new BadRequestException({
        code: 'WHATSAPP_FORWARD_CONNECTION_MISMATCH',
        message: 'Encaminhamento entre conexoes WhatsApp diferentes nao e permitido.',
      });
    }

    if (
      targetConversation.whatsAppConnection.status !== 'CONNECTED' ||
      !targetConversation.whatsAppConnection.connected ||
      !targetConversation.whatsAppConnection.loggedIn
    ) {
      throw new ConflictException('Conexao WhatsApp da conversa de destino nao esta operacional.');
    }

    const existing = await this.findConversationMessageByRequestId(
      targetConversation.whatsAppConnectionId,
      dto.requestId.trim(),
    );

    if (existing) {
      this.assertMessageBelongsToConversation(existing, targetConversation.id);
      const existingMetadata = this.rawMetadataObject(existing.rawMetadata);

      if (
        existingMetadata.source !== 'forward' ||
        existingMetadata.forwardedFromConversationId !== sourceConversation.id ||
        existingMetadata.forwardedFromMessageId !== sourceMessage.id
      ) {
        throw new ConflictException(
          'requestId ja foi usado por outro envio para esta conversa de destino.',
        );
      }

      return this.presentConversationMessage(existing);
    }

    if (sourceMessage.deletedAt || sourceMessage.deletedForEveryone) {
      throw new BadRequestException({
        code: 'WHATSAPP_FORWARD_MESSAGE_DELETED',
        message: 'Nao e possivel encaminhar uma mensagem apagada.',
      });
    }

    const supportedTypes = new Set<WhatsAppConversationMessageType>([
      'TEXT',
      'IMAGE',
      'VIDEO',
      'AUDIO',
      'DOCUMENT',
      'STICKER',
    ]);

    if (!supportedTypes.has(sourceMessage.type)) {
      throw new BadRequestException({
        code: 'WHATSAPP_FORWARD_TYPE_UNSUPPORTED',
        message: 'Este tipo de mensagem nao pode ser encaminhado.',
      });
    }

    if (
      sourceMessage.type === 'STICKER' &&
      this.normalizeMediaMimeType(sourceMessage.mediaMimeType ?? '') !== 'image/webp'
    ) {
      throw new BadRequestException({
        code: 'WHATSAPP_FORWARD_STICKER_UNSUPPORTED',
        message: 'Nesta versao, somente figurinhas WEBP podem ser encaminhadas.',
      });
    }

    const requestId = dto.requestId.trim();
    const metadata: ForwardMessageMetadata = {
      forwardedFromConversationId: sourceConversation.id,
      forwardedFromMessageId: sourceMessage.id,
      ...(this.isManualOutboundVoiceMessage(sourceMessage) ? { forwardPtt: true } : {}),
    };

    if (sourceMessage.type === 'TEXT') {
      const body = sourceMessage.text?.trim();

      if (!body) {
        throw new BadRequestException({
          code: 'WHATSAPP_FORWARD_TEXT_EMPTY',
          message: 'A mensagem nao possui texto para encaminhar.',
        });
      }

      return this.sendConversationTextMessage(targetConversation.id, { body, requestId }, metadata);
    }

    let media: DownloadedConversationMedia;

    try {
      media = await this.downloadConversationMessageMedia(sourceConversation.id, sourceMessage.id);
    } catch {
      throw new UnprocessableEntityException({
        code: 'WHATSAPP_FORWARD_MEDIA_UNAVAILABLE',
        message: 'Nao foi possivel encaminhar esta midia.',
      });
    }

    return this.sendConversationMediaMessage(targetConversation.id, {
      file: {
        buffer: media.buffer,
        mimetype: media.mimetype,
        originalname: media.fileName,
        size: media.buffer.length,
      },
      ...((sourceMessage.type === 'IMAGE' || sourceMessage.type === 'VIDEO') && sourceMessage.text
        ? { caption: sourceMessage.text }
        : {}),
      requestId,
      ...(sourceMessage.type === 'STICKER' ? { mediaKind: 'STICKER' } : {}),
      forwardMetadata: metadata,
      audioPtt: metadata.forwardPtt ?? false,
      mediaDurationSeconds: sourceMessage.mediaDurationSeconds,
    });
  }

  async setConversationPresence(id: string, dto: SetWhatsAppConversationPresenceDto) {
    const state = dto.state;
    const media = dto.media ?? undefined;

    if (state !== 'composing' && state !== 'paused') {
      throw new BadRequestException('Estado de presence WhatsApp invalido.');
    }

    if (media !== undefined && media !== 'audio') {
      throw new BadRequestException('Midia de presence WhatsApp invalida.');
    }

    if (state === 'paused' && media !== undefined) {
      throw new BadRequestException('Presence paused nao aceita midia.');
    }

    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: { id },
      include: { whatsAppConnection: true },
    });

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    const predecessorPreparation =
      await this.prisma.whatsAppConversationSuccessorPreparation.findUnique({
        where: { predecessorConversationId: conversation.id },
        select: { status: true },
      });
    if (predecessorPreparation?.status === 'PREPARED') {
      return { success: false };
    }

    await this.assertConversationIsCurrentOutboundTarget(conversation.id);

    if (conversation.provider !== 'KIRAGO') {
      throw new BadRequestException('Provider WhatsApp da conversa nao suportado para presence.');
    }

    if (!conversation.phoneNormalized) {
      throw new BadRequestException('Conversa WhatsApp sem telefone disponivel.');
    }

    this.assertInternationalWhatsAppOutboundBlocked(conversation);
    const connection = conversation.whatsAppConnection;

    if (
      connection.id !== conversation.whatsAppConnectionId ||
      connection.provider !== conversation.provider
    ) {
      throw new BadRequestException('Conexao WhatsApp invalida para esta conversa.');
    }

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
    }

    const input: ChatPresenceInput = {
      phone: conversation.phoneNormalized,
      state,
      ...(state === 'composing' && media === 'audio' ? { media: 'audio' } : {}),
    };
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);

    try {
      await this.mapConnectionProviderError(connection, () =>
        this.provider.setChatPresence(instanceToken, input),
      );
    } catch (error) {
      this.logger.warn(
        `WhatsApp presence provider failed conversation=${conversation.id} connection=${connection.id} state=${state} media=${media ?? 'none'} message=${this.sanitizeError(error)}`,
      );
      return { success: false };
    }

    return { success: true };
  }

  async updateConversationMessageReaction(
    conversationId: string,
    messageId: string,
    dto: UpdateWhatsAppMessageReactionDto,
  ) {
    return this.withMessageActionLock(messageId, () =>
      this.updateConversationMessageReactionUnlocked(conversationId, messageId, dto),
    );
  }

  private async updateConversationMessageReactionUnlocked(
    conversationId: string,
    messageId: string,
    dto: UpdateWhatsAppMessageReactionDto,
  ) {
    const emoji = dto.emoji ?? null;

    if (emoji !== null && !this.isAllowedReactionEmoji(emoji)) {
      throw new BadRequestException('Reacao WhatsApp invalida.');
    }

    const target = await this.prisma.whatsAppMessage.findFirst({
      where: { id: messageId, conversationId },
      include: {
        conversation: { include: { whatsAppConnection: true, client: true } },
        ...whatsappMessageReplyInclude,
      },
    });

    if (!target) {
      throw new NotFoundException('Mensagem WhatsApp nao encontrada nesta conversa.');
    }

    const conversation = target.conversation;
    const recipient = this.resolveWhatsAppOutboundRecipient(
      conversation,
      'MANUAL_CONVERSATION_ACTION',
    );
    this.assertLinkedClientIdentity(conversation, recipient.e164, recipient.kind);
    const connection = conversation.whatsAppConnection;

    if (
      target.conversationId !== conversation.id ||
      target.whatsAppConnectionId !== conversation.whatsAppConnectionId ||
      target.provider !== conversation.provider
    ) {
      throw new BadRequestException('Mensagem WhatsApp nao pertence a esta conversa.');
    }

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
    }

    if (!target.providerMessageId) {
      throw new BadRequestException('Mensagem WhatsApp ainda nao possui id do provider.');
    }

    if (target.deletedAt || target.deletedForEveryone) {
      throw new ConflictException('Mensagem apagada nao pode receber reacao.');
    }

    const latest = await this.revalidateConversationMessageActionTarget(
      conversationId,
      messageId,
      target.providerMessageId,
      conversation.clientId,
    );
    if (latest.target.deletedAt || latest.target.deletedForEveryone) {
      throw new ConflictException('Mensagem apagada nao pode receber reacao.');
    }
    const ownReaction = latest.target.reactions.find(
      (reaction) => reaction.reactorKey === this.ownReactionKey(),
    );
    if (emoji !== null && ownReaction?.emoji === emoji) {
      return this.presentConversationMessage(latest.target);
    }
    const instanceToken = this.encryption.decrypt(latest.connection.providerTokenEncrypted);

    await this.mapConnectionProviderError(latest.connection, () =>
      this.provider.sendReaction(instanceToken, {
        phone: latest.recipient.digits,
        providerMessageId: latest.target.providerMessageId!,
        isOwnMessage: latest.target.direction === 'OUTBOUND',
        emoji,
      }),
    );

    const updated = await this.prisma.$transaction(async (tx) => {
      if (emoji === null) {
        await tx.whatsAppMessageReaction.deleteMany({
          where: { messageId: target.id, reactorKey: this.ownReactionKey() },
        });
      } else {
        await tx.whatsAppMessageReaction.upsert({
          where: {
            messageId_reactorKey: {
              messageId: target.id,
              reactorKey: this.ownReactionKey(),
            },
          },
          create: {
            messageId: target.id,
            whatsAppConnectionId: target.whatsAppConnectionId,
            provider: target.provider,
            emoji,
            reactorKey: this.ownReactionKey(),
            isFromMe: true,
          },
          update: {
            emoji,
            isFromMe: true,
            participant: null,
          },
        });
      }

      return tx.whatsAppMessage.findUniqueOrThrow({
        where: { id: target.id },
        include: whatsappMessageReplyInclude,
      });
    });

    this.emitMessageUpdated(conversation.id, target.id);
    return this.presentConversationMessage(updated);
  }

  async deleteConversationMessage(conversationId: string, messageId: string) {
    return this.withMessageActionLock(messageId, () =>
      this.deleteConversationMessageUnlocked(conversationId, messageId),
    );
  }

  private async deleteConversationMessageUnlocked(conversationId: string, messageId: string) {
    const target = await this.prisma.whatsAppMessage.findFirst({
      where: { id: messageId, conversationId },
      include: {
        conversation: { include: { whatsAppConnection: true, client: true } },
        ...whatsappMessageReplyInclude,
      },
    });

    if (!target) {
      throw new NotFoundException('Mensagem WhatsApp nao encontrada nesta conversa.');
    }

    const conversation = target.conversation;
    const recipient = this.resolveWhatsAppOutboundRecipient(
      conversation,
      'MANUAL_CONVERSATION_ACTION',
    );
    this.assertLinkedClientIdentity(conversation, recipient.e164, recipient.kind);
    const connection = conversation.whatsAppConnection;

    if (
      target.conversationId !== conversation.id ||
      target.whatsAppConnectionId !== conversation.whatsAppConnectionId ||
      target.provider !== conversation.provider
    ) {
      throw new BadRequestException('Mensagem WhatsApp nao pertence a esta conversa.');
    }

    if (target.deletedAt || target.deletedForEveryone) {
      return this.presentConversationMessage(target);
    }

    if (target.direction !== 'OUTBOUND') {
      throw new ConflictException('Somente mensagens enviadas pelo CRM podem ser apagadas.');
    }

    if (!target.providerMessageId) {
      throw new BadRequestException('Mensagem WhatsApp ainda nao possui id do provider.');
    }

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
    }

    const latest = await this.revalidateConversationMessageActionTarget(
      conversationId,
      messageId,
      target.providerMessageId,
      conversation.clientId,
    );
    if (latest.target.deletedAt || latest.target.deletedForEveryone) {
      return this.presentConversationMessage(latest.target);
    }
    if (latest.target.direction !== 'OUTBOUND') {
      throw new ConflictException('Somente mensagens enviadas pelo CRM podem ser apagadas.');
    }
    const instanceToken = this.encryption.decrypt(latest.connection.providerTokenEncrypted);

    await this.mapConnectionProviderError(latest.connection, () =>
      this.provider.deleteMessage(instanceToken, {
        phone: latest.recipient.digits,
        providerMessageId: latest.target.providerMessageId!,
      }),
    );

    const updated = await this.prisma.whatsAppMessage.update({
      where: { id: target.id },
      data: {
        deletedAt: new Date(),
        deletedForEveryone: true,
      },
      include: whatsappMessageReplyInclude,
    });

    this.emitMessageUpdated(conversation.id, target.id);
    return this.presentConversationMessage(updated);
  }

  async editConversationMessage(
    conversationId: string,
    messageId: string,
    dto: EditWhatsAppConversationMessageDto,
  ) {
    return this.withMessageActionLock(messageId, async () => {
      const body = dto.body.trim();

      if (!body) {
        throw new BadRequestException('Mensagem obrigatoria.');
      }

      const target = await this.prisma.whatsAppMessage.findFirst({
        where: { id: messageId, conversationId },
        include: {
          conversation: { include: { whatsAppConnection: true, client: true } },
          ...whatsappMessageReplyInclude,
        },
      });

      if (!target) {
        throw new NotFoundException('Mensagem WhatsApp nao encontrada nesta conversa.');
      }

      const conversation = target.conversation;
      const recipient = this.resolveWhatsAppOutboundRecipient(
        conversation,
        'MANUAL_CONVERSATION_ACTION',
      );
      this.assertLinkedClientIdentity(conversation, recipient.e164, recipient.kind);
      const connection = conversation.whatsAppConnection;

      if (
        target.conversationId !== conversation.id ||
        target.whatsAppConnectionId !== conversation.whatsAppConnectionId ||
        target.provider !== conversation.provider
      ) {
        throw new BadRequestException('Mensagem WhatsApp nao pertence a esta conversa.');
      }

      if (target.direction !== 'OUTBOUND') {
        throw new ConflictException('Somente mensagens enviadas pelo CRM podem ser editadas.');
      }

      if (target.type !== 'TEXT') {
        throw new ConflictException('Somente mensagens de texto podem ser editadas.');
      }

      if (target.deletedAt || target.deletedForEveryone) {
        throw new ConflictException('Mensagem apagada nao pode ser editada.');
      }

      if (!target.providerMessageId) {
        throw new BadRequestException('Mensagem WhatsApp ainda nao possui id do provider.');
      }

      if (body === target.text?.trim()) {
        throw new ConflictException('O novo texto deve ser diferente do texto atual.');
      }

      if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
        throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
      }

      const latest = await this.revalidateConversationMessageActionTarget(
        conversationId,
        messageId,
        target.providerMessageId,
        conversation.clientId,
      );
      if (latest.target.direction !== 'OUTBOUND') {
        throw new ConflictException('Somente mensagens enviadas pelo CRM podem ser editadas.');
      }
      if (latest.target.type !== 'TEXT') {
        throw new ConflictException('Somente mensagens de texto podem ser editadas.');
      }
      if (latest.target.deletedAt || latest.target.deletedForEveryone) {
        throw new ConflictException('Mensagem apagada nao pode ser editada.');
      }
      if (body === latest.target.text?.trim()) {
        throw new ConflictException('O novo texto deve ser diferente do texto atual.');
      }
      const instanceToken = this.encryption.decrypt(latest.connection.providerTokenEncrypted);

      await this.mapConnectionProviderError(latest.connection, () =>
        this.provider.editMessage(instanceToken, {
          phone: latest.recipient.digits,
          providerMessageId: latest.target.providerMessageId!,
          body,
        }),
      );

      const editedAt = new Date();
      let editedLatestMessage = false;
      const updated = await this.prisma.$transaction(async (tx) => {
        const latestMessage = await tx.whatsAppMessage.findFirst({
          where: { conversationId: conversation.id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true },
        });
        editedLatestMessage = latestMessage?.id === target.id;

        const message = await tx.whatsAppMessage.update({
          where: { id: target.id },
          data: { text: body, editedAt },
          include: whatsappMessageReplyInclude,
        });

        if (editedLatestMessage) {
          await tx.whatsAppConversation.update({
            where: { id: conversation.id },
            data: {
              lastMessagePreview: this.conversationLastMessagePreview('TEXT', { text: body }),
            },
          });
        }

        return message;
      });

      this.emitMessageUpdated(conversation.id, target.id);
      if (editedLatestMessage) {
        this.emitConversationUpdated(conversation.id);
      }

      return this.presentConversationMessage(updated);
    });
  }

  private async withMessageActionLock<T>(messageId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.messageActionQueue.get(messageId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.catch(() => undefined).then(() => current);
    this.messageActionQueue.set(messageId, queued);

    await previous.catch(() => undefined);

    try {
      return await action();
    } finally {
      release();
      if (this.messageActionQueue.get(messageId) === queued) {
        this.messageActionQueue.delete(messageId);
      }
    }
  }

  async sendConversationMediaMessage(
    id: string,
    input: {
      file?: ConversationMediaUploadFile;
      caption?: string;
      requestId?: string;
      replyToMessageId?: string;
      mediaKind?: string;
      forwardMetadata?: ForwardMessageMetadata;
      audioPtt?: boolean;
      mediaDurationSeconds?: number | null;
    },
  ) {
    const requestId = input.requestId?.trim();

    if (!requestId) {
      throw new BadRequestException('requestId obrigatorio.');
    }

    const preparedMedia = this.prepareConversationMedia(
      input.file,
      this.parseConversationMediaKind(input.mediaKind),
    );
    const media = {
      ...preparedMedia,
      durationSeconds:
        typeof input.mediaDurationSeconds === 'number' && input.mediaDurationSeconds >= 0
          ? input.mediaDurationSeconds
          : preparedMedia.durationSeconds,
    };
    const mediaType = media.kind;
    const caption = input.caption?.trim() || null;
    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: { id },
      include: { client: true, whatsAppConnection: true },
    });

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    await this.assertConversationIsCurrentOutboundTarget(conversation.id);

    const operation: WhatsAppOutboundOperation = 'MANUAL_CONVERSATION_MEDIA';
    const recipient = this.resolveWhatsAppOutboundRecipient(conversation, operation);
    this.assertLinkedClientIdentity(conversation, recipient.e164, recipient.kind);
    const connection = conversation.whatsAppConnection;

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
    }

    const existing = await this.findConversationMessageByRequestId(connection.id, requestId);

    if (existing) {
      this.assertMessageBelongsToConversation(existing, conversation.id);
      return this.presentConversationMessage(existing);
    }

    const replyTarget = await this.resolveConversationReplyTarget(
      conversation,
      input.replyToMessageId,
    );

    if (replyTarget && mediaType !== 'STICKER') {
      throw new BadRequestException('Resposta com anexo ainda nao esta disponivel.');
    }

    const pendingResult = await this.createPendingConversationMediaMessage(conversation, {
      media,
      caption,
      requestId,
      replyTarget: mediaType === 'STICKER' ? replyTarget : null,
      ...(input.forwardMetadata ? { forwardMetadata: input.forwardMetadata } : {}),
    });
    if (!pendingResult.created) {
      return this.presentConversationMessage(pendingResult.message);
    }
    const pending = pendingResult.message;

    let latest = { conversation, recipient };
    if (recipient.kind !== 'BR_OPERATIONAL') {
      try {
        latest = await this.revalidateManualConversationOutbound({
          conversationId: conversation.id,
          expectedClientId: conversation.clientId,
          expectedConnectionId: connection.id,
          expectedDigits: recipient.digits,
          operation,
        });
      } catch (error) {
        await this.failPendingConversationMessage(
          pending.id,
          conversation.id,
          'A identidade da conversa nao passou na revalidacao anterior ao envio de midia.',
        );
        throw error;
      }
    }

    try {
      await this.assertConversationIsCurrentOutboundTarget(conversation.id);
    } catch (error) {
      await this.failPendingConversationMessage(
        pending.id,
        conversation.id,
        'A conversa foi substituida antes do envio de midia.',
      );
      throw error;
    }
    const latestConnection = latest.conversation.whatsAppConnection;
    const instanceToken = this.encryption.decrypt(latestConnection.providerTokenEncrypted);
    let result: { providerMessageId: string | null; sentAt?: Date | null };

    try {
      if (mediaType === 'IMAGE') {
        result = await this.mapConnectionProviderError(latestConnection, () =>
          this.provider.sendImage(instanceToken, {
            phone: latest.recipient.digits,
            imageDataUrl: media.dataUrl,
            caption,
            requestId,
          }),
        );
      } else if (mediaType === 'AUDIO') {
        result = await this.mapConnectionProviderError(latestConnection, () =>
          this.provider.sendAudio(instanceToken, {
            phone: latest.recipient.digits,
            audioDataUrl: media.dataUrl,
            mimeType: media.mimeType,
            seconds: media.durationSeconds,
            ptt: input.audioPtt ?? false,
            requestId,
          }),
        );
      } else if (mediaType === 'VIDEO') {
        result = await this.mapConnectionProviderError(latestConnection, () =>
          this.provider.sendVideo(instanceToken, {
            phone: latest.recipient.digits,
            videoDataUrl: media.dataUrl,
            caption,
            mimeType: media.mimeType,
            requestId,
          }),
        );
      } else if (mediaType === 'STICKER') {
        result = await this.mapConnectionProviderError(latestConnection, () =>
          this.provider.sendSticker(instanceToken, {
            phone: latest.recipient.digits,
            sticker: media.dataUrl,
            requestId,
            ...(replyTarget ? { reply: { stanzaId: replyTarget.message.providerMessageId! } } : {}),
          }),
        );
      } else {
        result = await this.mapConnectionProviderError(latestConnection, () =>
          this.provider.sendDocument(instanceToken, {
            phone: latest.recipient.digits,
            documentDataUrl: media.dataUrl,
            fileName: media.fileName,
            requestId,
          }),
        );
      }
    } catch (error) {
      if (recipient.kind !== 'BR_OPERATIONAL' && error instanceof ServiceUnavailableException) {
        return this.keepConversationMessagePendingAfterUncertainProviderResult({
          conversationId: conversation.id,
          error,
          messageId: pending.id,
          source: 'manual_outbound_media_send',
        });
      }
      const failed = await this.prisma.whatsAppMessage.update({
        where: { id: pending.id },
        data: {
          status: 'FAILED',
          failedAt: new Date(),
          rawMetadata: input.forwardMetadata
            ? {
                ...this.rawMetadataWithError(
                  pending.rawMetadata,
                  this.sanitizeError(error),
                  'manual_outbound_media_send',
                ),
                mimeType: media.mimeType,
                fileName: media.fileName,
                sizeBytes: media.sizeBytes,
              }
            : {
                source: 'manual_outbound_media_send',
                errorMessage: this.sanitizeError(error),
                mimeType: media.mimeType,
                fileName: media.fileName,
                sizeBytes: media.sizeBytes,
              },
        },
      });

      this.emitMessageUpdated(conversation.id, failed.id);
      return this.presentConversationMessage(failed);
    }

    const localMediaResult = await this.storeOutboundLocalMediaSafely(
      connection.id,
      pending.id,
      media,
    );

    await this.rememberConversationProviderConfirmation({
      messageId: pending.id,
      providerMessageId: result.providerMessageId,
      rawMetadata: this.rawMetadataWithLocalMedia(
        pending.rawMetadata,
        localMediaResult.localMedia,
        localMediaResult.errorMessage,
      ),
    });

    if (recipient.kind !== 'BR_OPERATIONAL' && !result.providerMessageId) {
      return this.keepConversationMessagePendingAfterUncertainProviderResult({
        conversationId: conversation.id,
        error: new Error('Kirago confirmou a requisicao sem retornar providerMessageId.'),
        messageId: pending.id,
        source: 'manual_outbound_media_send',
      });
    }

    const sentAt = result.sentAt ?? new Date();

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const message = await tx.whatsAppMessage.update({
          where: { id: pending.id },
          data: {
            status: 'SENT',
            providerMessageId: result.providerMessageId,
            sentAt,
            failedAt: null,
            rawMetadata: this.rawMetadataWithLocalMedia(
              pending.rawMetadata,
              localMediaResult.localMedia,
              localMediaResult.errorMessage,
            ),
          },
        });

        await tx.whatsAppConversation.update({
          where: { id: conversation.id },
          data: {
            lastMessageAt: sentAt,
            lastMessagePreview: this.conversationLastMessagePreview(mediaType, {
              text: caption,
              mediaFileName: media.fileName,
            }),
            needsManualFollowUp: false,
          },
        });

        await this.attendanceService?.recordManualOutboundMessage(tx, {
          conversationId: conversation.id,
          messageId: message.id,
          occurredAt: sentAt,
        });

        return message;
      });

      this.emitMessageCreated(conversation.id, updated.id, updated.direction);
      this.emitConversationUpdated(conversation.id);
      return this.presentConversationMessage(updated);
    } catch (error) {
      if (localMediaResult.localMedia) {
        await this.deleteLocalMediaQuietly(localMediaResult.localMedia.storageKey);
      }

      return this.keepConversationMessagePendingAfterProviderSuccess({
        conversationId: conversation.id,
        error,
        messageId: pending.id,
      });
    }
  }

  async sendConversationVoiceMessage(
    id: string,
    input: {
      file?: ConversationMediaUploadFile;
      requestId?: string;
      durationSeconds?: string | number;
    },
  ) {
    const requestId = input.requestId?.trim();

    if (!requestId) {
      throw new BadRequestException('requestId obrigatorio.');
    }

    this.validateConversationVoiceUpload(input.file);

    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: { id },
      include: { client: true, whatsAppConnection: true },
    });

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    await this.assertConversationIsCurrentOutboundTarget(conversation.id);

    const operation: WhatsAppOutboundOperation = 'MANUAL_CONVERSATION_VOICE';
    const recipient = this.resolveWhatsAppOutboundRecipient(conversation, operation);
    this.assertLinkedClientIdentity(conversation, recipient.e164, recipient.kind);
    const connection = conversation.whatsAppConnection;

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
    }

    const existing = await this.findConversationMessageByRequestId(connection.id, requestId);

    if (existing) {
      this.assertMessageBelongsToConversation(existing, conversation.id);
      return this.presentConversationMessage(existing);
    }

    const media = await this.prepareConversationVoiceMedia(input.file, input.durationSeconds);
    const pendingResult = await this.createPendingConversationMediaMessage(conversation, {
      media,
      caption: null,
      requestId,
      source: 'manual_outbound_voice_send',
    });
    if (!pendingResult.created) {
      return this.presentConversationMessage(pendingResult.message);
    }
    const pending = pendingResult.message;

    let latest = { conversation, recipient };
    if (recipient.kind !== 'BR_OPERATIONAL') {
      try {
        latest = await this.revalidateManualConversationOutbound({
          conversationId: conversation.id,
          expectedClientId: conversation.clientId,
          expectedConnectionId: connection.id,
          expectedDigits: recipient.digits,
          operation,
        });
      } catch (error) {
        await this.failPendingConversationMessage(
          pending.id,
          conversation.id,
          'A identidade da conversa nao passou na revalidacao anterior ao envio de voz.',
        );
        throw error;
      }
    }

    try {
      await this.assertConversationIsCurrentOutboundTarget(conversation.id);
    } catch (error) {
      await this.failPendingConversationMessage(
        pending.id,
        conversation.id,
        'A conversa foi substituida antes do envio de voz.',
      );
      throw error;
    }
    const latestConnection = latest.conversation.whatsAppConnection;
    const instanceToken = this.encryption.decrypt(latestConnection.providerTokenEncrypted);
    let result: { providerMessageId: string | null };

    try {
      result = await this.mapConnectionProviderError(latestConnection, () =>
        this.provider.sendAudio(instanceToken, {
          phone: latest.recipient.digits,
          audioDataUrl: media.dataUrl,
          mimeType: media.mimeType,
          seconds: media.durationSeconds,
          ptt: true,
          requestId,
        }),
      );
    } catch (error) {
      if (recipient.kind !== 'BR_OPERATIONAL' && error instanceof ServiceUnavailableException) {
        return this.keepConversationMessagePendingAfterUncertainProviderResult({
          conversationId: conversation.id,
          error,
          messageId: pending.id,
          source: 'manual_outbound_voice_send',
        });
      }
      const failed = await this.prisma.whatsAppMessage.update({
        where: { id: pending.id },
        data: {
          status: 'FAILED',
          failedAt: new Date(),
          rawMetadata: {
            source: 'manual_outbound_voice_send',
            errorMessage: this.sanitizeError(error),
            mimeType: media.mimeType,
            sizeBytes: media.sizeBytes,
            durationSeconds: media.durationSeconds,
          },
        },
      });

      this.emitMessageUpdated(conversation.id, failed.id);
      return this.presentConversationMessage(failed);
    }

    const localMediaResult = await this.storeOutboundLocalMediaSafely(
      connection.id,
      pending.id,
      media,
    );

    await this.rememberConversationProviderConfirmation({
      messageId: pending.id,
      providerMessageId: result.providerMessageId,
      rawMetadata: this.rawMetadataWithLocalMedia(
        pending.rawMetadata,
        localMediaResult.localMedia,
        localMediaResult.errorMessage,
      ),
    });

    if (recipient.kind !== 'BR_OPERATIONAL' && !result.providerMessageId) {
      return this.keepConversationMessagePendingAfterUncertainProviderResult({
        conversationId: conversation.id,
        error: new Error('Kirago confirmou a requisicao sem retornar providerMessageId.'),
        messageId: pending.id,
        source: 'manual_outbound_voice_send',
      });
    }

    const sentAt = new Date();

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const message = await tx.whatsAppMessage.update({
          where: { id: pending.id },
          data: {
            status: 'SENT',
            providerMessageId: result.providerMessageId,
            sentAt,
            failedAt: null,
            rawMetadata: this.rawMetadataWithLocalMedia(
              pending.rawMetadata,
              localMediaResult.localMedia,
              localMediaResult.errorMessage,
            ),
          },
        });

        await tx.whatsAppConversation.update({
          where: { id: conversation.id },
          data: {
            lastMessageAt: sentAt,
            lastMessagePreview: this.conversationLastMessagePreview('AUDIO', {
              text: null,
              mediaFileName: media.fileName,
            }),
            needsManualFollowUp: false,
          },
        });

        await this.attendanceService?.recordManualOutboundMessage(tx, {
          conversationId: conversation.id,
          messageId: message.id,
          occurredAt: sentAt,
        });

        return message;
      });

      this.emitMessageCreated(conversation.id, updated.id, updated.direction);
      this.emitConversationUpdated(conversation.id);
      return this.presentConversationMessage(updated);
    } catch (error) {
      if (localMediaResult.localMedia) {
        await this.deleteLocalMediaQuietly(localMediaResult.localMedia.storageKey);
      }

      return this.keepConversationMessagePendingAfterProviderSuccess({
        conversationId: conversation.id,
        error,
        messageId: pending.id,
      });
    }
  }

  async retryConversationMessage(id: string) {
    const message = await this.prisma.whatsAppMessage.findUnique({
      where: { id },
      include: {
        conversation: true,
        whatsAppConnection: true,
      },
    });

    if (!message) {
      throw new NotFoundException('Mensagem WhatsApp nao encontrada.');
    }

    await this.assertConversationIsCurrentOutboundTarget(message.conversationId);

    this.assertInternationalWhatsAppOutboundBlocked(message.conversation);
    if (message.direction !== 'OUTBOUND') {
      throw new ConflictException('Somente mensagens outbound podem ser reenviadas.');
    }

    if (message.status !== 'FAILED') {
      throw new ConflictException('Somente mensagens com falha podem ser reenviadas.');
    }

    const connection = message.whatsAppConnection;

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta operacional.');
    }

    const retryAttemptId = randomUUID();
    const prepared = await this.prepareRetryConversationMessage(message);
    const claimed = await this.prisma.whatsAppMessage.updateMany({
      where: { id: message.id, direction: 'OUTBOUND', status: 'FAILED' },
      data: {
        status: 'PENDING',
        requestId: retryAttemptId,
        providerMessageId: null,
        failedAt: null,
        rawMetadata: this.retryRawMetadata(message.rawMetadata, {
          retryAttemptId,
          retryStatus: 'PENDING',
        }),
      },
    });

    if (claimed.count !== 1) {
      const current = await this.prisma.whatsAppMessage.findUnique({ where: { id: message.id } });

      if (!current) {
        throw new NotFoundException('Mensagem WhatsApp nao encontrada.');
      }

      return this.presentConversationMessage(current);
    }

    this.emitMessageUpdated(message.conversationId, message.id);

    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);
    let result: { providerMessageId: string | null };

    try {
      await this.assertConversationIsCurrentOutboundTarget(message.conversationId);
      result = await this.mapConnectionProviderError(connection, () =>
        prepared.send(instanceToken, retryAttemptId),
      );
    } catch (error) {
      const errorMessage = this.sanitizeError(error);
      const failed = await this.prisma.whatsAppMessage.update({
        where: { id: message.id },
        data: {
          status: 'FAILED',
          failedAt: new Date(),
          rawMetadata: this.retryRawMetadata(message.rawMetadata, {
            retryAttemptId,
            retryStatus: 'FAILED',
            errorMessage,
          }),
        },
      });

      this.logger.warn(
        `WhatsApp message retry failed message=${message.id} type=${message.type} error=${errorMessage}`,
      );
      this.emitMessageUpdated(message.conversationId, failed.id);
      return this.presentConversationMessage(failed);
    }

    await this.rememberConversationProviderConfirmation({
      messageId: message.id,
      providerMessageId: result.providerMessageId,
      rawMetadata: this.retryRawMetadata(message.rawMetadata, {
        retryAttemptId,
        retryStatus: 'PROVIDER_CONFIRMED',
      }),
    });

    const sentAt = new Date();

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const updatedMessage = await tx.whatsAppMessage.update({
          where: { id: message.id },
          data: {
            status: 'SENT',
            providerMessageId: result.providerMessageId,
            sentAt,
            failedAt: null,
            rawMetadata: this.retryRawMetadata(message.rawMetadata, {
              retryAttemptId,
              retryStatus: 'SENT',
            }),
          },
        });

        await tx.whatsAppConversation.update({
          where: { id: message.conversationId },
          data: {
            lastMessageAt: sentAt,
            lastMessagePreview: this.conversationLastMessagePreview(message.type, {
              text: message.text,
              mediaFileName: message.mediaFileName,
            }),
            needsManualFollowUp: false,
          },
        });

        return updatedMessage;
      });

      this.logger.log(
        `WhatsApp message retry succeeded message=${message.id} type=${message.type}`,
      );
      this.emitMessageUpdated(message.conversationId, updated.id);
      this.emitConversationUpdated(message.conversationId);
      return this.presentConversationMessage(updated);
    } catch (error) {
      return this.keepConversationMessagePendingAfterProviderSuccess({
        conversationId: message.conversationId,
        error,
        messageId: message.id,
      });
    }
  }

  async linkConversationClient(
    id: string,
    dto: LinkWhatsAppConversationClientDto,
    actorUserId: string,
  ) {
    const linked = await this.prisma.$transaction(async (tx) => {
      const [conversation, client] = await Promise.all([
        tx.whatsAppConversation.findUnique({
          where: { id },
          include: { client: { select: { id: true, name: true } } },
        }),
        tx.client.findUnique({
          where: { id: dto.clientId },
          select: {
            id: true,
            name: true,
            phone: true,
            phoneNormalized: true,
            phoneE164: true,
          },
        }),
      ]);

      if (!conversation) {
        throw new NotFoundException('Conversa WhatsApp nao encontrada.');
      }

      if (!client) {
        throw new NotFoundException('Cliente nao encontrado.');
      }

      if (conversation.clientId === client.id) {
        const current = await tx.whatsAppConversation.findUnique({
          where: { id },
          include: {
            client: {
              select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
            },
            whatsAppConnection: {
              select: { name: true, providerInstanceName: true, providerUserId: true },
            },
            labelAssignments: {
              select: { label: { select: { id: true, name: true, color: true } } },
              orderBy: { label: { name: 'asc' } },
            },
          },
        });
        return this.presentConversation(current!);
      }

      if (conversation.clientId) {
        throw new ConflictException({
          code: 'CONVERSATION_ALREADY_LINKED',
          message: 'Esta conversa ja esta vinculada a outro cliente.',
          currentClientId: conversation.clientId,
          currentClientName: conversation.client?.name ?? null,
        });
      }

      this.assertConversationClientPhoneCompatibility(conversation, client);

      await this.linkConversationClientInTransaction(tx, {
        conversationId: conversation.id,
        client,
        actorUserId,
        source: 'MANUAL_LINK',
      });

      const linked = await tx.whatsAppConversation.findUnique({
        where: { id },
        include: {
          client: {
            select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
          },
          whatsAppConnection: {
            select: { name: true, providerInstanceName: true, providerUserId: true },
          },
          labelAssignments: {
            select: { label: { select: { id: true, name: true, color: true } } },
            orderBy: { label: { name: 'asc' } },
          },
        },
      });

      return this.presentConversation(linked!);
    });

    const continuityCandidate = await this.prisma.whatsAppConversation.findUnique({
      where: { id },
      select: {
        id: true,
        whatsAppConnectionId: true,
        clientId: true,
        phoneNormalized: true,
        phoneE164: true,
        createdAt: true,
      },
    });
    if (continuityCandidate?.clientId) {
      await this.tryReconcileConversationContinuity(this.prisma, continuityCandidate, actorUserId);
    }

    this.emitConversationUpdated(id);
    return linked;
  }

  private assertConversationClientPhoneCompatibility(
    conversation: { phoneE164?: string | null },
    client: { phoneE164?: string | null },
  ) {
    const clientIdentity = client.phoneE164 ? normalizePhone(client.phoneE164) : null;

    if (!conversation.phoneE164) {
      if (clientIdentity?.status === 'valid' && clientIdentity.country !== 'BR') {
        throw new ConflictException(
          'A conversa nao possui identidade E.164 comprovada para vinculo internacional.',
        );
      }

      return;
    }

    const conversationIdentity = normalizePhone(conversation.phoneE164);
    if (conversationIdentity.status !== 'valid') {
      throw new ConflictException('A identidade telefonica da conversa exige revisao.');
    }

    const requiresExactInternationalMatch =
      conversationIdentity.country !== 'BR' ||
      (clientIdentity?.status === 'valid' && clientIdentity.country !== 'BR');

    if (!requiresExactInternationalMatch) return;

    if (!client.phoneE164 || clientIdentity?.status !== 'valid') {
      throw new ConflictException(
        'Cliente sem identidade E.164 compativel com a conversa internacional.',
      );
    }

    if (comparePhoneIdentities(conversationIdentity.e164, client.phoneE164).status !== 'match') {
      throw new ConflictException(
        'O telefone do cliente nao corresponde exatamente a conversa internacional.',
      );
    }
  }

  async markConversationAsRead(id: string) {
    const current = this.markReadInFlight.get(id);
    if (current) return current;

    const promise = this.markConversationAsReadOnce(id).finally(() => {
      this.markReadInFlight.delete(id);
    });
    this.markReadInFlight.set(id, promise);
    return promise;
  }

  private async markConversationAsReadOnce(id: string) {
    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: { id },
      include: {
        client: {
          select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
        },
        whatsAppConnection: true,
        labelAssignments: {
          select: { label: { select: { id: true, name: true, color: true } } },
          orderBy: { label: { name: 'asc' } },
        },
        attendances: {
          where: { status: { in: ['PENDING', 'IN_PROGRESS'] } },
          select: {
            id: true,
            status: true,
            openedAt: true,
            firstAgentReplyAt: true,
            inboundMessagesCount: true,
            outboundMessagesCount: true,
          },
          orderBy: { openedAt: 'desc' },
          take: 1,
        },
        autoReplyExecutions: {
          where: { status: 'SENT', sentAt: { not: null } },
          select: { id: true, sentAt: true, config: { select: { mode: true } } },
          orderBy: { sentAt: 'desc' },
          take: 1,
        },
        predecessorPreparation: {
          select: {
            id: true,
            status: true,
            targetConnectionId: true,
            successorConversationId: true,
          },
        },
      },
    });

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    const unreadSnapshot = conversation.unreadCount;
    if (unreadSnapshot <= 0) {
      return this.presentConversation(conversation);
    }

    const phone = conversation.phoneNormalized;
    if (!phone) {
      this.logger.warn(`WhatsApp markread skipped conversation=${id} reason=missing_phone`);
      return this.presentConversation(conversation);
    }
    const providerPhone = this.resolveKiragoMarkReadPhone(id, phone);

    const messages = await this.prisma.whatsAppMessage.findMany({
      where: {
        conversationId: id,
        direction: 'INBOUND',
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { providerMessageId: true },
      take: unreadSnapshot,
    });
    const providerMessageIds: string[] = [];
    const seenProviderMessageIds = new Set<string>();
    for (const message of [...messages].reverse()) {
      if (!message.providerMessageId) {
        this.logger.warn(
          `WhatsApp markread stopped conversation=${id} missingProviderMessageId=true`,
        );
        break;
      }
      if (!seenProviderMessageIds.has(message.providerMessageId)) {
        providerMessageIds.push(message.providerMessageId);
        seenProviderMessageIds.add(message.providerMessageId);
      }
    }

    if (!providerMessageIds.length) {
      this.logger.warn(`WhatsApp markread skipped conversation=${id} reason=no_provider_ids`);
      return this.presentConversation(conversation);
    }

    let confirmedReadCount = 0;
    try {
      const instanceToken = this.encryption.decrypt(
        conversation.whatsAppConnection.providerTokenEncrypted,
      );
      for (const batch of chunks(providerMessageIds, 100)) {
        await this.provider.markMessagesAsRead(instanceToken, {
          messageIds: batch,
          phone: providerPhone,
        });
        confirmedReadCount += batch.length;
      }
    } catch (error) {
      this.logger.warn(
        `WhatsApp markread provider failed conversation=${id} connection=${conversation.whatsAppConnectionId} confirmed=${confirmedReadCount} pending=${providerMessageIds.length - confirmedReadCount} message=${this.sanitizeError(error)}`,
      );
      if (confirmedReadCount === 0) {
        return this.presentConversation(conversation);
      }
    }

    const updated = await this.prisma.whatsAppConversation.update({
      where: { id },
      data: { unreadCount: { decrement: confirmedReadCount } },
      include: {
        client: {
          select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
        },
        whatsAppConnection: {
          select: { name: true, providerInstanceName: true, providerUserId: true },
        },
        labelAssignments: {
          select: { label: { select: { id: true, name: true, color: true } } },
          orderBy: { label: { name: 'asc' } },
        },
        predecessorPreparation: {
          select: {
            id: true,
            status: true,
            targetConnectionId: true,
            successorConversationId: true,
          },
        },
      },
    });

    this.emitConversationUpdated(id);
    return this.presentConversation(updated);
  }

  async resolveConversation(
    id: string,
    dto: ResolveWhatsAppAttendanceDto = {},
    actorUserId?: string,
  ) {
    if (this.attendanceService && actorUserId) {
      await this.attendanceService.resolveActiveAttendance(id, actorUserId, dto);
      const conversation = await this.findConversationForRead(id);
      if (!conversation) throw new NotFoundException('Conversa WhatsApp nao encontrada.');
      return this.presentConversation(conversation);
    }

    await this.ensureConversationExists(id);
    const conversation = await this.prisma.whatsAppConversation.update({
      where: { id },
      data: { status: 'RESOLVED' },
      include: {
        client: {
          select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
        },
        whatsAppConnection: {
          select: { name: true, providerInstanceName: true, providerUserId: true },
        },
        labelAssignments: {
          select: { label: { select: { id: true, name: true, color: true } } },
          orderBy: { label: { name: 'asc' } },
        },
      },
    });

    this.emitConversationUpdated(id);
    return this.presentConversation(conversation);
  }

  async providerHealth() {
    try {
      return await this.provider.health();
    } catch {
      return { online: false, version: null };
    }
  }

  async listPendingContacts(query: ListWhatsAppPendingContactsDto) {
    const page = query.page ?? 1;
    const pageSize = Math.min(query.pageSize ?? 20, pageSizeLimit);
    const where = this.buildPendingContactWhere(query);
    const orderBy = this.buildPendingContactOrderBy(query);

    const [items, total] = await this.prisma.$transaction([
      this.prisma.whatsAppPendingContact.findMany({
        where,
        include: { whatsAppConnection: true, client: true },
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.whatsAppPendingContact.count({ where }),
    ]);

    return {
      items: items.map((contact) => this.presentPendingContact(contact)),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
    };
  }

  async pendingContactsSummary() {
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);

    const [pending, approvedToday, ignored] = await this.prisma.$transaction([
      this.prisma.whatsAppPendingContact.count({ where: { status: 'PENDENTE' } }),
      this.prisma.whatsAppPendingContact.count({
        where: { status: 'APROVADO', approvedAt: { gte: todayStart } },
      }),
      this.prisma.whatsAppPendingContact.count({ where: { status: 'IGNORADO' } }),
    ]);

    return { pending, approvedToday, ignored };
  }

  async getPendingContact(id: string) {
    const contact = await this.prisma.whatsAppPendingContact.findUnique({
      where: { id },
      include: {
        whatsAppConnection: true,
        client: true,
        inboundMessages: { orderBy: { receivedAt: 'desc' }, take: 20 },
      },
    });

    if (!contact) {
      throw new NotFoundException('Contato da lista de espera nao encontrado.');
    }

    return this.presentPendingContactDetail(contact);
  }

  async ignorePendingContact(id: string, dto: IgnoreWhatsAppPendingContactDto) {
    const current = await this.prisma.whatsAppPendingContact.findUnique({ where: { id } });

    if (!current) {
      throw new NotFoundException('Contato da lista de espera nao encontrado.');
    }

    if (current.status !== 'PENDENTE') {
      throw new BadRequestException('Somente contatos pendentes podem ser ignorados.');
    }

    const contact = await this.prisma.whatsAppPendingContact.update({
      where: { id },
      data: {
        status: 'IGNORADO',
        ignoredAt: new Date(),
        ignoreReason: this.optionalTrim(dto.reason),
      },
      include: { whatsAppConnection: true, client: true },
    });

    return this.presentPendingContact(contact);
  }

  async reopenPendingContact(id: string) {
    const current = await this.prisma.whatsAppPendingContact.findUnique({ where: { id } });

    if (!current) {
      throw new NotFoundException('Contato da lista de espera nao encontrado.');
    }

    if (current.status !== 'IGNORADO') {
      throw new BadRequestException('Somente contatos ignorados podem ser reabertos.');
    }

    const contact = await this.prisma.whatsAppPendingContact.update({
      where: { id },
      data: { status: 'PENDENTE', ignoredAt: null, ignoreReason: null },
      include: { whatsAppConnection: true, client: true },
    });

    return this.presentPendingContact(contact);
  }

  async approvePendingContact(
    id: string,
    dto: ApproveWhatsAppPendingContactDto,
    actorUserId: string,
  ) {
    const pending = await this.prisma.whatsAppPendingContact.findUnique({ where: { id } });

    if (!pending) {
      throw new NotFoundException('Contato da lista de espera nao encontrado.');
    }

    if (pending.status === 'APROVADO') {
      if (!pending.clientId) {
        throw new ConflictException('Contato ja aprovado sem cliente vinculado.');
      }

      const approvedClient = await this.prisma.client.findUnique({
        where: { id: pending.clientId },
        include: { plan: true },
      });

      if (!approvedClient) {
        throw new ConflictException(
          'Contato ja aprovado, mas cliente vinculado nao foi encontrado.',
        );
      }

      return this.presentApprovedClient(approvedClient, {
        reusedApproval: true,
        message: 'Contato ja aprovado anteriormente.',
      });
    }

    const approvedPhone = this.resolvePendingContactPhone(pending);

    const dueDate = parseBusinessDate(dto.dueDate);
    await this.plansService.ensureActivePlan(dto.planId);
    const generateInitialReceivable = dto.generateInitialReceivable ?? true;
    const sendPixWhatsAppNow =
      approvedPhone.country === 'BR' &&
      generateInitialReceivable &&
      (dto.sendPixWhatsAppNow ?? true);

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await this.referralsService?.lockOperationalFence?.(tx);
        const claimed = await tx.whatsAppPendingContact.updateMany({
          where: { id, status: 'PENDENTE' },
          data: { ignoreReason: null },
        });

        if (claimed.count !== 1) {
          throw new ConflictException(
            'O contato pendente ja foi processado por outra solicitacao.',
          );
        }

        const created = await tx.client.create({
          data: {
            name: dto.name.trim(),
            phone: pending.phone,
            phoneNormalized: approvedPhone.digits,
            phoneE164: this.internationalPhoneInputEnabled() ? approvedPhone.e164 : null,
            email: this.optionalTrim(dto.email),
            reference: dto.reference.trim(),
            planId: dto.planId,
            recurringValue: dto.recurringValue,
            dueDate,
            billingAnchorDay: getBusinessDateDay(dueDate),
            billingNoticeDays: dto.billingNoticeDays,
            notes: this.optionalTrim(dto.notes),
            status: 'PENDENTE_PAGAMENTO',
          },
          include: { plan: true },
        });

        const clientReference = await tx.clientReference.create({
          data: {
            clientId: created.id,
            reference: dto.reference.trim(),
            planId: dto.planId,
            recurringValue: dto.recurringValue,
            dueDate,
            billingAnchorDay: getBusinessDateDay(dueDate),
            billingNoticeDays: dto.billingNoticeDays,
            notes: this.optionalTrim(dto.notes),
            status: 'PENDENTE_PAGAMENTO',
          },
        });

        const initialReceivable = generateInitialReceivable
          ? await tx.receivable.create({
              data: {
                clientId: created.id,
                clientReferenceId: clientReference.id,
                purpose: 'INITIAL_ACTIVATION',
                description: `Cobranca inicial de ativacao - ${created.plan.name}`,
                amount: dto.recurringValue,
                dueDate,
                status: 'PENDENTE',
              },
            })
          : null;

        await tx.whatsAppPendingContact.update({
          where: { id },
          data: {
            status: 'APROVADO',
            clientId: created.id,
            approvedAt: new Date(),
            ignoredAt: null,
            ignoreReason: null,
          },
        });

        await tx.whatsAppInboundMessage.updateMany({
          where: { pendingContactId: id },
          data: { clientId: created.id },
        });

        await tx.clientEvent.create({
          data: {
            clientId: created.id,
            type: 'CLIENT_CREATED',
            title: 'Cliente criado aguardando primeiro pagamento.',
            description: generateInitialReceivable
              ? 'Cliente criado a partir da Lista de Espera com cobranca inicial de ativacao.'
              : 'Cliente criado a partir da Lista de Espera sem cobranca inicial.',
            metadata: {
              pendingContactId: id,
              initialReceivableId: initialReceivable?.id ?? null,
              clientReferenceId: clientReference.id,
              status: 'PENDENTE_PAGAMENTO',
            },
            createdByUserId: actorUserId,
          },
        });

        await this.referralsService?.createPending(tx, {
          referredClientId: created.id,
          referredClientReferenceId: clientReference.id,
          referrerClientId: dto.referrerClientId,
          rewardType: dto.referralRewardType,
          rewardValue: dto.referralRewardValue,
          rewardDescription: dto.referralRewardDescription,
          actorUserId,
        });

        return { client: created, initialReceivable };
      });

      const activation = await this.processInitialActivationAfterApproval({
        clientId: result.client.id,
        receivableId: result.initialReceivable?.id ?? null,
        sendPixWhatsAppNow,
        actorUserId,
      });

      return this.presentApprovedClient(
        result.client,
        approvedPhone.country !== 'BR' && generateInitialReceivable
          ? {
              ...activation,
              warning:
                'Cobranca inicial criada sem PIX ou envio WhatsApp, indisponiveis para telefone internacional.',
            }
          : activation,
      );
    } catch (error) {
      this.handleClientCreationError(error);
    }
  }

  private resolvePendingContactPhone(pending: {
    phone: string;
    phoneNormalized: string;
    phoneE164?: string | null;
  }) {
    const legacyIdentity = normalizePhone(`+${pending.phoneNormalized}`);

    if (legacyIdentity.status !== 'valid') {
      throw new ConflictException(
        'A identidade de telefone do contato e invalida e exige revisao.',
      );
    }

    if (!pending.phoneE164) {
      if (legacyIdentity.country !== 'BR') {
        throw new ConflictException(
          'A identidade internacional do contato nao possui E.164 comprovado.',
        );
      }

      return {
        country: legacyIdentity.country,
        digits: legacyIdentity.digits,
        e164: legacyIdentity.e164,
      };
    }

    const canonicalIdentity = normalizePhone(pending.phoneE164);
    const comparison = comparePhoneIdentities(pending.phoneE164, legacyIdentity.e164);

    if (canonicalIdentity.status !== 'valid' || comparison.status !== 'match') {
      throw new ConflictException(
        'As identidades de telefone do contato estao divergentes e exigem revisao.',
      );
    }

    if (
      canonicalIdentity.country !== 'BR' &&
      this.config.get<string>('PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED') !== 'true'
    ) {
      throw new ConflictException('O cadastro internacional de clientes esta desabilitado.');
    }

    return {
      country: canonicalIdentity.country,
      digits: canonicalIdentity.digits,
      e164: canonicalIdentity.e164,
    };
  }

  private internationalPhoneInputEnabled() {
    return (
      this.config.get<string>('PHONE_INTERNATIONAL_ENABLED') === 'true' ||
      this.config.get<string>('PHONE_INTERNATIONAL_CLIENT_WRITE_ENABLED') === 'true'
    );
  }

  private async processInitialActivationAfterApproval(input: {
    clientId: string;
    receivableId: string | null;
    sendPixWhatsAppNow: boolean;
    actorUserId: string;
  }): Promise<InitialActivationResult> {
    if (!input.receivableId) {
      return { message: 'Cliente cadastrado aguardando primeiro pagamento.' };
    }

    const result: InitialActivationResult = {
      initialReceivableId: input.receivableId,
      message: 'Cliente cadastrado e cobranca inicial criada.',
    };

    if (!input.sendPixWhatsAppNow) {
      return result;
    }

    let intent: Awaited<ReturnType<FinanceService['createReceivablePix']>>;

    try {
      intent = await this.financeService.createReceivablePix(input.receivableId, input.actorUserId);
      result.paymentIntentId = intent.id;
    } catch (error) {
      return {
        ...result,
        warning: 'Cliente cadastrado e cobranca criada, mas nao foi possivel gerar/enviar o PIX.',
        message: this.sanitizeError(error),
      };
    }

    try {
      const dispatch = await this.sendInitialActivationPixMessage(
        input.clientId,
        input.receivableId,
        intent,
        input.actorUserId,
      );
      result.messageDispatchId = dispatch.id;
      if (dispatch.status !== 'SENT') {
        return {
          ...result,
          warning: 'Cliente cadastrado e cobranca criada, mas nao foi possivel gerar/enviar o PIX.',
          message: dispatch.errorMessage ?? 'Falha ao enviar PIX pelo WhatsApp.',
        };
      }

      result.message = 'Cliente cadastrado, cobranca criada e PIX enviado pelo WhatsApp.';
      return result;
    } catch (error) {
      return {
        ...result,
        warning: 'Cliente cadastrado e cobranca criada, mas nao foi possivel gerar/enviar o PIX.',
        message: this.sanitizeError(error),
      };
    }
  }

  private async sendInitialActivationPixMessage(
    clientId: string,
    receivableId: string,
    intent: Awaited<ReturnType<FinanceService['createReceivablePix']>>,
    actorUserId: string,
  ) {
    const [connection, receivable, template] = await Promise.all([
      this.requireConnection(),
      this.prisma.receivable.findUnique({
        where: { id: receivableId },
        include: { client: true, clientReference: { include: { plan: true } } },
      }),
      this.prisma.messageTemplate.findFirst({
        where: { type: 'INITIAL_ACTIVATION', active: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    if (!receivable || receivable.clientId !== clientId) {
      throw new NotFoundException('Cobranca inicial nao encontrada.');
    }

    if (!template) {
      throw new NotFoundException('Template de ativacao inicial nao configurado.');
    }

    if (!intent.pixCopyPaste) {
      throw new ConflictException('PIX sem copia e cola disponivel.');
    }

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp nao esta operacional.');
    }

    this.assertInternationalWhatsAppOutboundBlocked(receivable.client);
    const phone = normalizeBrazilPhone(receivable.client!.phoneNormalized);
    const body = this.renderInitialActivationTemplate(template.content, {
      nome: receivable.client!.name,
      primeiroNome: this.firstName(receivable.client!.name),
      valor: this.formatCurrency(receivable.amount),
      vencimento: this.formatDisplayDate(receivable.dueDate),
      plano: receivable.clientReference!.plan.name,
      referencia: receivable.clientReference!.reference,
      pix: intent.pixCopyPaste,
    });
    const requestId = `initial-activation:${clientId}:${receivableId}`;
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);

    const { dispatch, created } = await this.createPendingDispatch({
      clientId,
      clientReferenceId: receivable.clientReferenceId!,
      connectionId: connection.id,
      receivableId,
      templateId: template.id,
      phone,
      body,
      requestId,
      origin: 'INITIAL_ACTIVATION',
      idempotencyKey: requestId,
    });

    if (!created || dispatch.status === 'SENT') {
      return this.presentDispatch(dispatch);
    }

    try {
      const latestReceivable = await this.prisma.receivable.findUnique({
        where: { id: receivableId },
        include: { client: true, clientReference: { include: { plan: true } } },
      });

      if (
        !latestReceivable ||
        latestReceivable.clientId !== clientId ||
        latestReceivable.status !== 'PENDENTE' ||
        !latestReceivable.client?.phoneNormalized
      ) {
        throw new ConflictException(
          'Cobranca ou destinatario foi alterado antes do envio. Tente novamente.',
        );
      }

      this.assertInternationalWhatsAppOutboundBlocked(latestReceivable.client);
      if (normalizeBrazilPhone(latestReceivable.client.phoneNormalized) !== dispatch.phone) {
        throw new ConflictException(
          'Telefone do cliente foi alterado antes do envio. Tente novamente.',
        );
      }

      await this.preparedSuccessorGuard.assertAutomatedOutboundAllowed(
        connection.id,
        dispatch.phone,
      );

      const sentResult = await this.mapProviderError(() =>
        this.provider.sendText(instanceToken, { phone, body, requestId }),
      );

      const updated = await this.prisma.$transaction(async (tx) => {
        const sent = await tx.messageDispatch.update({
          where: { id: dispatch.id },
          data: {
            status: 'SENT',
            providerMessageId: sentResult.providerMessageId,
            sentAt: new Date(),
            errorMessage: null,
          },
          include: { client: true, whatsAppConnection: true },
        });

        await tx.clientEvent.create({
          data: {
            clientId,
            type: 'WHATSAPP_MESSAGE_SENT',
            title: 'PIX inicial enviado pelo WhatsApp.',
            description: this.messagePreview(body),
            metadata: {
              messageDispatchId: sent.id,
              receivableId,
              paymentIntentId: intent.id,
              requestId,
            },
            createdByUserId: actorUserId,
          },
        });

        return sent;
      });

      return this.presentDispatch(updated);
    } catch (error) {
      const updated = await this.prisma.messageDispatch.update({
        where: { id: dispatch.id },
        data: {
          status: 'FAILED',
          errorMessage: this.sanitizeError(error),
        },
        include: { client: true, whatsAppConnection: true },
      });

      return this.presentDispatch(updated);
    }
  }

  async receiveWebhook(payload: unknown) {
    if (!payload || typeof payload !== 'object') {
      throw new BadRequestException('Payload invalido.');
    }

    const normalized = this.normalizer.normalize(payload);

    // Raw media debug remains available for individual/unknown fixtures, but group content is
    // categorically excluded from operational logs.
    if (!normalized || normalized.kind !== 'MESSAGE' || !normalized.isGroup) {
      this.logMediaDebugPayload(payload);
    }

    if (normalized?.kind === 'MESSAGE_RECEIPT') {
      return { received: true, ...(await this.processMessageReceiptWebhook(normalized)) };
    }

    if (normalized?.kind === 'CHAT_PRESENCE') {
      return { received: true, ...(await this.processChatPresenceWebhook(normalized)) };
    }

    if (normalized && this.isKiragoReactionPayload(payload, normalized)) {
      return { received: true, ...(await this.processInboundReactionWebhook(payload, normalized)) };
    }

    if (!normalized) {
      return { received: true, processed: false, reason: 'ignored_event' };
    }

    if (normalized.isGroup) {
      return {
        received: true,
        ...(this.groupMessagesService
          ? await this.groupMessagesService.receive(normalized)
          : { processed: false, reason: 'ignored_group' }),
      };
    }

    if (!normalized.phone) {
      return { received: true, processed: false, reason: 'missing_phone' };
    }

    if (!this.hasRenderableWebhookMessageContent(normalized)) {
      return { received: true, processed: false, reason: 'no_renderable_content' };
    }

    const incoming = { ...normalized, phone: normalized.phone };
    const connection = await this.findConnectionForWebhook(normalized);

    if (!connection) {
      return { received: true, processed: false, reason: 'connection_not_found' };
    }

    const clients = await this.findClientsForIncomingPhone(incoming);

    if (normalized.direction === 'OUTGOING') {
      const conversationResult = await this.processConversationWebhookSafely(
        connection,
        incoming,
        clients,
      );
      return {
        received: true,
        processed: conversationResult.processed,
        action: conversationResult.action,
        conversation: conversationResult,
      };
    }

    const ambiguousLegacyIdentity = await this.hasAmbiguousLegacyInternationalIdentity(
      connection.id,
      incoming,
    );
    const legacyResult = await this.processIncomingWebhook(
      connection.id,
      incoming,
      clients,
      ambiguousLegacyIdentity,
    );

    if (legacyResult.action === 'duplicate_message') {
      return { received: true, ...legacyResult };
    }

    if (legacyResult.action === 'ambiguous_legacy_phone_identity') {
      return { received: true, ...legacyResult };
    }

    const conversationResult = await this.processConversationWebhookSafely(
      connection,
      incoming,
      clients,
    );
    await this.triggerAutoReplySafely(connection.id, conversationResult, incoming);
    return { received: true, ...legacyResult, conversation: conversationResult };
  }

  private async triggerAutoReplySafely(
    whatsAppConnectionId: string,
    result: {
      action?: string;
      conversationId?: string;
      messageId?: string;
      processed?: boolean;
    },
    normalized: Pick<NormalizedWhatsAppMessage, 'phoneCountry'>,
  ) {
    if (
      (normalized.phoneCountry !== undefined && normalized.phoneCountry !== 'BR') ||
      !this.autoReplyService ||
      !result.processed ||
      result.action !== 'conversation_message_persisted' ||
      !result.conversationId ||
      !result.messageId
    ) {
      return;
    }

    try {
      await this.autoReplyService.tryReplyToInbound({
        whatsAppConnectionId,
        conversationId: result.conversationId,
        triggerMessageId: result.messageId,
      });
    } catch (error) {
      this.logger.warn(
        `WhatsApp auto-reply evaluation failed connection=${whatsAppConnectionId} conversation=${result.conversationId} message=${this.sanitizeError(error)}`,
      );
    }
  }

  private logMediaDebugPayload(payload: unknown) {
    if (this.config.get<string>('WHATSAPP_MEDIA_DEBUG') !== 'true') {
      return;
    }

    const debugPayload = this.buildMediaDebugPayload(payload);

    if (!debugPayload) {
      return;
    }

    this.logger.log(`[WHATSAPP_MEDIA_DEBUG] ${JSON.stringify(debugPayload)}`);
  }

  private buildMediaDebugPayload(payload: unknown): MediaDebugPayload | null {
    const body = this.asRecord(payload);

    if (!body || body.type !== 'Message') {
      return null;
    }

    const event = this.asRecord(body.event);
    const info = this.asRecord(event?.Info);
    const message = this.asRecord(event?.Message);

    if (!message) {
      return null;
    }

    const imageMessage = this.asRecord(message.imageMessage);
    const documentMessage = this.asRecord(message.documentMessage);
    const audioMessage = this.asRecord(message.audioMessage);
    const videoMessage = this.asRecord(message.videoMessage);
    const mediaType = imageMessage
      ? 'IMAGE'
      : documentMessage
        ? 'DOCUMENT'
        : audioMessage
          ? 'AUDIO'
          : videoMessage
            ? 'VIDEO'
            : null;
    const media = imageMessage ?? documentMessage ?? audioMessage ?? videoMessage;

    if (!mediaType || !media) {
      return null;
    }

    const debugPayload: MediaDebugPayload = {
      mediaType,
      isFromMe: info?.IsFromMe === true,
      providerMessageId: this.debugStringOrNull(info?.ID),
      instanceName: this.debugStringOrNull(body.instanceName),
      messageKeys: this.safeObjectKeys(message),
      mediaKeys: this.safeObjectKeys(media),
      nestedObjectKeys: this.safeNestedObjectKeys(media),
      url: this.summarizeMediaField(media, ['url', 'Url', 'URL']),
      directPath: this.summarizeMediaField(media, ['directPath', 'DirectPath']),
      mediaKey: this.summarizeMediaField(media, ['mediaKey', 'MediaKey']),
      mimetype: this.summarizeMediaValue(media, ['mimetype', 'Mimetype']),
      fileEncSHA256: this.summarizeMediaField(media, ['fileEncSHA256', 'FileEncSHA256']),
      fileSHA256: this.summarizeMediaField(media, ['fileSHA256', 'FileSHA256']),
      fileLength: this.summarizeMediaValue(media, ['fileLength', 'FileLength']),
      caption: this.summarizeCaption(media),
    };

    if (mediaType === 'DOCUMENT') {
      debugPayload.fileName = this.summarizeDocumentFileName(media);
    }

    return debugPayload;
  }

  private summarizeMediaField(
    media: Record<string, unknown>,
    keys: readonly string[],
  ): MediaDebugFieldSummary {
    const value = this.mediaFieldValue(media, keys);

    return {
      present: value.present,
      type: value.present ? this.debugType(value.value) : null,
      length: value.present ? this.debugLength(value.value) : null,
    };
  }

  private summarizeMediaValue(
    media: Record<string, unknown>,
    keys: readonly string[],
  ): MediaDebugValueSummary {
    const value = this.mediaFieldValue(media, keys);
    const summary: MediaDebugValueSummary = {
      present: value.present,
      type: value.present ? this.debugType(value.value) : null,
      length: value.present ? this.debugLength(value.value) : null,
    };

    if (
      value.present &&
      (typeof value.value === 'string' ||
        typeof value.value === 'number' ||
        typeof value.value === 'boolean' ||
        value.value === null)
    ) {
      summary.value = value.value;
    }

    return summary;
  }

  private summarizeDocumentFileName(media: Record<string, unknown>) {
    const value = this.mediaFieldValue(media, ['fileName', 'FileName']);
    const fileName = typeof value.value === 'string' ? value.value : null;
    const extensionMatch = fileName?.match(/\.([a-z0-9]{1,16})$/i);

    return {
      present: value.present,
      extension: extensionMatch ? (extensionMatch[1]?.toLowerCase() ?? null) : null,
      length: value.present ? this.debugLength(value.value) : null,
    };
  }

  private summarizeCaption(media: Record<string, unknown>) {
    const value = this.mediaFieldValue(media, ['caption', 'Caption']);

    return {
      present: value.present,
      length: value.present ? this.debugLength(value.value) : null,
    };
  }

  private mediaFieldValue(media: Record<string, unknown>, keys: readonly string[]) {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(media, key)) {
        return { present: true, value: media[key] };
      }
    }

    return { present: false, value: undefined };
  }

  private debugStringOrNull(value: unknown) {
    return typeof value === 'string' && value.trim() ? value : null;
  }

  private isKiragoReactionPayload(payload: unknown, normalized: NormalizedWhatsAppMessage) {
    if (normalized.messageType === 'reaction') {
      return true;
    }

    const body = this.asRecord(payload);

    if (!body || body.type !== 'Message') {
      return false;
    }

    const event = this.asRecord(body.event);
    const info = this.asRecord(body.Info) ?? this.asRecord(event?.Info);
    const message = this.asRecord(body.Message) ?? this.asRecord(event?.Message);

    if (this.asRecord(message?.reactionMessage)) {
      return true;
    }

    const infoType = this.safeProbeValue(info?.Type)?.toLowerCase();
    return Boolean(infoType?.includes('reaction'));
  }

  private normalizeInboundReactionPayload(
    payload: unknown,
    normalized: NormalizedWhatsAppMessage,
  ): NormalizedInboundReaction | null {
    const body = this.asRecord(payload);

    if (!body) {
      return null;
    }

    const event = this.asRecord(body.event);
    const info = this.asRecord(body.Info) ?? this.asRecord(event?.Info);
    const message = this.asRecord(body.Message) ?? this.asRecord(event?.Message);
    const data = this.asRecord(body.data);
    const reaction =
      this.asRecord(message?.reactionMessage) ??
      this.asRecord(body.reactionMessage) ??
      this.asRecord(event?.reactionMessage) ??
      this.asRecord(data?.reactionMessage);
    const reactionKey = this.asRecord(reaction?.key) ?? this.asRecord(reaction?.Key);
    const emoji = this.reactionTextValue(reaction);
    const explicitRemove = this.booleanLike(
      this.firstProbeRawValue(reaction, ['remove', 'Remove', 'unreact', 'Unreact']),
    );
    const remove = explicitRemove === true || !emoji;

    return {
      providerReactionId: this.stringValue(info?.ID ?? info?.id ?? normalized.messageId),
      targetProviderMessageId: this.stringValue(this.firstProbeRawValue(reactionKey, ['ID', 'id'])),
      emoji,
      isFromMe: normalized.direction === 'OUTGOING',
      targetFromMe: this.booleanLike(this.firstProbeRawValue(reactionKey, ['fromMe', 'FromMe'])),
      remoteJid: this.stringValue(
        this.firstProbeRawValue(reactionKey, ['remoteJID', 'remoteJid', 'RemoteJID', 'RemoteJid']),
      ),
      remove,
      senderTimestampMS: this.stringValue(
        this.firstProbeRawValue(reaction, ['senderTimestampMS', 'SenderTimestampMS']),
      ),
    };
  }

  private async processInboundReactionWebhook(
    payload: unknown,
    normalized: NormalizedWhatsAppMessage,
  ) {
    if (normalized.isGroup) {
      return { processed: false, reason: 'ignored_group_reaction' };
    }

    const reaction = this.normalizeInboundReactionPayload(payload, normalized);

    if (!reaction?.targetProviderMessageId) {
      this.logger.log('Kirago reaction_target_not_found target=unknown reason=missing_target');
      return { processed: false, reason: 'reaction_target_not_found' };
    }

    const connection = await this.findConnectionForWebhook(normalized);

    if (!connection) {
      return { processed: false, reason: 'connection_not_found' };
    }

    if (reaction.isFromMe) {
      this.logger.log(
        `Kirago reaction_ignored_self providerReactionId=${this.maskProbeId(
          reaction.providerReactionId,
        )} target=${this.maskProbeId(reaction.targetProviderMessageId)}`,
      );
      return { processed: false, reason: 'reaction_ignored_self' };
    }

    const target = await this.prisma.whatsAppMessage.findFirst({
      where: {
        provider: 'KIRAGO',
        whatsAppConnectionId: connection.id,
        providerMessageId: reaction.targetProviderMessageId,
      },
      include: whatsappMessageReplyInclude,
    });

    if (!target) {
      this.logger.log(
        `Kirago reaction_target_not_found connection=${connection.id} target=${this.maskProbeId(
          reaction.targetProviderMessageId,
        )}`,
      );
      return { processed: false, reason: 'reaction_target_not_found' };
    }

    const reactorKey = this.contactReactionKey();
    const updated = await this.prisma.$transaction(async (tx) => {
      if (reaction.remove) {
        await tx.whatsAppMessageReaction.deleteMany({
          where: { messageId: target.id, reactorKey },
        });
      } else if (reaction.emoji) {
        await tx.whatsAppMessageReaction.upsert({
          where: { messageId_reactorKey: { messageId: target.id, reactorKey } },
          create: {
            messageId: target.id,
            whatsAppConnectionId: target.whatsAppConnectionId,
            provider: target.provider,
            emoji: reaction.emoji,
            reactorKey,
            isFromMe: false,
            providerReactionId: reaction.providerReactionId,
            participant: null,
          },
          update: {
            emoji: reaction.emoji,
            isFromMe: false,
            providerReactionId: reaction.providerReactionId,
            participant: null,
          },
        });
      }

      return tx.whatsAppMessage.findUniqueOrThrow({
        where: { id: target.id },
        include: whatsappMessageReplyInclude,
      });
    });

    this.emitMessageUpdated(target.conversationId, target.id);
    this.logger.log(
      `Kirago reaction_processed action=${reaction.remove ? 'remove' : 'upsert'} target=${this.maskProbeId(
        reaction.targetProviderMessageId,
      )} providerReactionId=${this.maskProbeId(reaction.providerReactionId)}`,
    );

    return {
      processed: true,
      action: reaction.remove ? 'reaction_removed' : 'reaction_upserted',
      message: this.presentConversationMessage(updated),
    };
  }

  private async processChatPresenceWebhook(normalized: NormalizedWhatsAppChatPresence) {
    if (normalized.isGroup) {
      this.logger.log('Kirago chat_presence ignored_group_presence');
      return { processed: false, reason: 'ignored_group_presence' };
    }

    if (normalized.isFromMe) {
      this.logger.log('Kirago chat_presence ignored_self_presence');
      return { processed: false, reason: 'ignored_self_presence' };
    }

    if (normalized.state !== 'composing' && normalized.state !== 'paused') {
      this.logger.log(
        `Kirago chat_presence unsupported_presence_state state=${
          this.safeProbeNonSensitiveValue(normalized.state) ?? 'unknown'
        }`,
      );
      return { processed: false, reason: 'unsupported_presence_state' };
    }

    const presenceState = this.inboundConversationPresenceState(normalized);

    if (normalized.state === 'composing' && presenceState === null) {
      this.logger.log(
        `Kirago chat_presence unsupported_presence_media media=${
          this.safeProbeNonSensitiveValue(normalized.media) ?? 'none'
        }`,
      );
      return { processed: false, reason: 'unsupported_presence_media' };
    }

    const connection = await this.findConnectionForWebhook(normalized);

    if (!connection) {
      return { processed: false, reason: 'connection_not_found' };
    }

    const conversation = await this.findConversationForChatPresence(connection, normalized);

    if (!conversation) {
      this.logger.log('Kirago chat_presence_conversation_not_found');
      return { processed: false, reason: 'presence_conversation_not_found' };
    }

    if (normalized.state === 'paused') {
      this.emitConversationPresence(conversation.id, null);
      return { processed: true, action: 'presence_cleared' };
    }

    this.emitConversationPresence(conversation.id, presenceState);
    return {
      processed: true,
      action: presenceState === 'typing' ? 'presence_typing' : 'presence_recording_audio',
    };
  }

  private inboundConversationPresenceState(
    normalized: NormalizedWhatsAppChatPresence,
  ): InboundConversationPresenceState | null {
    if (normalized.state !== 'composing') {
      return null;
    }

    if (!normalized.media) {
      return 'typing';
    }

    return normalized.media === 'audio' ? 'recording_audio' : null;
  }

  private reactionTextValue(source: Record<string, unknown> | null) {
    const value = this.firstProbeRawValue(source, ['text', 'Text']);

    if (typeof value !== 'string') {
      return null;
    }

    const normalized = value.trim();
    return normalized || null;
  }

  private booleanLike(value: unknown) {
    if (typeof value === 'boolean') {
      return value;
    }

    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();

      if (['true', '1', 'yes'].includes(normalized)) {
        return true;
      }

      if (['false', '0', 'no'].includes(normalized)) {
        return false;
      }
    }

    return null;
  }

  private stringValue(value: unknown) {
    if (typeof value !== 'string' && typeof value !== 'number') {
      return null;
    }

    const normalized = String(value).trim();
    return normalized || null;
  }

  private firstProbeValue(source: Record<string, unknown> | null, keys: readonly string[]) {
    return this.safeProbeNonSensitiveValue(this.firstProbeRawValue(source, keys));
  }

  private firstProbeValueFromRecords(
    sources: readonly (Record<string, unknown> | null)[],
    keys: readonly string[],
  ) {
    return this.safeProbeNonSensitiveValue(this.firstProbeRawValueFromRecords(sources, keys));
  }

  private firstProbeRawValue(source: Record<string, unknown> | null, keys: readonly string[]) {
    if (!source) {
      return null;
    }

    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(source, key)) {
        return source[key];
      }
    }

    return null;
  }

  private firstProbeRawValueFromRecords(
    sources: readonly (Record<string, unknown> | null)[],
    keys: readonly string[],
  ) {
    for (const source of sources) {
      const value = this.firstProbeRawValue(source, keys);

      if (value !== null) {
        return value;
      }
    }

    return null;
  }

  private firstRecord(
    sources: readonly (Record<string, unknown> | null)[],
    keys: readonly string[],
  ) {
    const value = this.firstProbeRawValueFromRecords(sources, keys);

    return this.asRecord(value);
  }

  private safeProbeValue(value: unknown) {
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      return null;
    }

    const normalized = String(value).trim().replace(/\s+/g, '_');
    return normalized ? normalized.slice(0, 80) : null;
  }

  private maskProbeId(value: unknown) {
    const normalized = this.safeProbeValue(value);

    if (!normalized || this.looksSensitiveProbeValue(normalized)) {
      return 'unknown';
    }

    if (normalized.length <= 10) {
      return `${normalized.slice(0, 3)}...${normalized.slice(-2)}`;
    }

    return `${normalized.slice(0, 6)}...${normalized.slice(-4)}`;
  }

  private safeProbeNonSensitiveValue(value: unknown) {
    const normalized = this.safeProbeValue(value);

    if (!normalized || this.looksSensitiveProbeValue(normalized)) {
      return null;
    }

    return normalized;
  }

  private looksSensitiveProbeValue(value: string) {
    return (
      /^\+?\d{10,15}$/.test(value) ||
      /^https?:\/\//i.test(value) ||
      /base64/i.test(value) ||
      /token/i.test(value) ||
      value.length > 200
    );
  }

  private hasAnyOwnValue(source: Record<string, unknown> | null, keys: readonly string[]) {
    if (!source) {
      return false;
    }

    return keys.some((key) => Object.prototype.hasOwnProperty.call(source, key));
  }

  private debugType(value: unknown) {
    if (Array.isArray(value)) {
      return 'array';
    }

    if (Buffer.isBuffer(value)) {
      return 'buffer';
    }

    return value === null ? 'null' : typeof value;
  }

  private debugLength(value: unknown) {
    if (typeof value === 'string' || Array.isArray(value) || Buffer.isBuffer(value)) {
      return value.length;
    }

    if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      return null;
    }

    if (value && typeof value === 'object' && 'length' in value) {
      const length = (value as { length?: unknown }).length;
      return typeof length === 'number' && Number.isFinite(length) ? length : null;
    }

    return null;
  }

  private safeObjectKeys(value: unknown) {
    const record = this.asRecord(value);

    if (!record) {
      return [];
    }

    return [...new Set(Object.keys(record).map((key) => this.safeDebugKey(key)))].sort();
  }

  private safeNestedObjectKeys(media: Record<string, unknown>) {
    const entries: Record<string, string[]> = {};

    for (const [key, value] of Object.entries(media)) {
      if (this.asRecord(value)) {
        entries[key] = this.safeObjectKeys(value);
      }
    }

    return entries;
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Buffer.isBuffer(value)) {
      return null;
    }

    return value as Record<string, unknown>;
  }

  private safeDebugKey(key: string) {
    return /(authorization|cookies?|token)/i.test(key) ? '[redacted-key]' : key;
  }

  private async processIncomingWebhook(
    connectionId: string,
    normalized: NormalizedWhatsAppMessage & { phone: string },
    clients: Array<{ id: string }>,
    ambiguousLegacyIdentity = false,
  ) {
    const client = clients.length === 1 ? clients[0] : null;

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const inbound = await tx.whatsAppInboundMessage.create({
          data: {
            whatsAppConnectionId: connectionId,
            clientId: client?.id ?? null,
            providerMessageId: normalized.messageId,
            phoneNormalized: normalized.phone,
            direction: normalized.direction,
            messageType: this.toPrismaMessageType(normalized.messageType),
            text: normalized.text,
            messageTimestamp: normalized.messageTimestamp,
            receivedAt: normalized.receivedAt,
            contactName: normalized.contactName,
            instanceName: normalized.instanceName,
            providerUserId: normalized.providerUserId,
            mediaMetadata: (normalized.mediaMetadata ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          },
        });

        if (ambiguousLegacyIdentity) {
          return {
            processed: false,
            action: 'ambiguous_legacy_phone_identity',
            inboundMessageId: inbound.id,
          };
        }

        if (client) {
          return { processed: true, action: 'client_exists', inboundMessageId: inbound.id };
        }

        if (clients.length > 1) {
          return {
            processed: true,
            action: 'ambiguous_client_phone',
            inboundMessageId: inbound.id,
            clientMatches: clients.length,
          };
        }

        const contact = await tx.whatsAppPendingContact.upsert({
          where: {
            whatsAppConnectionId_phoneNormalized: {
              whatsAppConnectionId: connectionId,
              phoneNormalized: normalized.phone,
            },
          },
          create: {
            whatsAppConnectionId: connectionId,
            phone: normalized.phone,
            phoneNormalized: normalized.phone,
            phoneE164: normalized.phoneE164 ?? null,
            contactName: normalized.contactName,
            status: 'PENDENTE',
            firstMessageText: normalized.text,
            lastMessageText: normalized.text,
            firstMessageType: this.toPrismaMessageType(normalized.messageType),
            lastMessageType: this.toPrismaMessageType(normalized.messageType),
            firstMessageId: normalized.messageId,
            lastMessageId: normalized.messageId,
            firstContactAt: normalized.messageTimestamp ?? normalized.receivedAt,
            lastContactAt: normalized.messageTimestamp ?? normalized.receivedAt,
            messageCount: 1,
          },
          update: this.pendingContactWebhookUpdate(normalized),
        });

        await tx.whatsAppInboundMessage.update({
          where: { id: inbound.id },
          data: { pendingContactId: contact.id },
        });

        return {
          processed: true,
          action: 'pending_contact_upserted',
          pendingContactId: contact.id,
          inboundMessageId: inbound.id,
        };
      });

      return result;
    } catch (error) {
      if (this.isDuplicateInboundMessage(error)) {
        return { processed: true, action: 'duplicate_message' };
      }

      throw error;
    }
  }

  private async processConversationWebhookSafely(
    connection: WhatsAppConnection,
    normalized: NormalizedWhatsAppMessage & { phone: string },
    clients: Array<{ id: string }>,
  ) {
    try {
      return await this.processConversationWebhook(connection, normalized, clients);
    } catch (error) {
      let failure = error;

      if (this.isConversationIdentityConflict(error)) {
        try {
          return await this.processConversationWebhook(connection, normalized, clients);
        } catch (retryError) {
          failure = retryError;
        }
      }

      const message = this.sanitizeError(failure);
      this.logger.warn(
        `Falha ao persistir historico conversacional WhatsApp: operation=processConversationWebhook ${this.prismaErrorLogDetails(
          failure,
        )} message=${message}`,
      );
      return {
        processed: false,
        action: 'conversation_persistence_failed',
        errorMessage: message,
      };
    }
  }

  private async processMessageReceiptWebhook(normalized: NormalizedWhatsAppReceipt) {
    if (!normalized.state) {
      this.logger.log(
        `Kirago read receipt ignored state=${this.safeProbeNonSensitiveValue(normalized.rawState) ?? 'unknown'}`,
      );
      return { processed: false, reason: 'unknown_receipt_state' };
    }

    const receiptState = normalized.state;
    const providerMessageIds = [...new Set(normalized.providerMessageIds.filter(Boolean))];

    if (!providerMessageIds.length) {
      return { processed: false, reason: 'missing_message_ids' };
    }

    const connection = await this.findConnectionForWebhook(normalized);

    if (!connection) {
      return { processed: false, reason: 'connection_not_found' };
    }

    const receiptTimestamp = normalized.timestamp ?? normalized.receivedAt;
    const updated = await this.prisma.$transaction(async (tx) => {
      const messages = await tx.whatsAppMessage.findMany({
        where: {
          provider: 'KIRAGO',
          whatsAppConnectionId: connection.id,
          providerMessageId: { in: providerMessageIds },
          direction: 'OUTBOUND',
        },
      });
      const changed: Array<{ id: string; conversationId: string }> = [];

      for (const message of messages) {
        const data = this.buildReceiptStatusUpdate(message, receiptState, receiptTimestamp);

        if (!data) {
          continue;
        }

        const updatedMessage = await tx.whatsAppMessage.update({
          where: { id: message.id },
          data,
        });
        changed.push({ id: updatedMessage.id, conversationId: updatedMessage.conversationId });
      }

      return changed;
    });

    for (const message of updated) {
      this.emitMessageUpdated(message.conversationId, message.id);
    }

    this.logger.log(
      `Kirago receipt state=${receiptState} ids=${providerMessageIds.length} updated=${updated.length}`,
    );

    return {
      processed: updated.length > 0,
      action: updated.length > 0 ? 'receipt_status_updated' : 'receipt_status_unchanged',
      updatedCount: updated.length,
    };
  }

  private buildReceiptStatusUpdate(
    message: WhatsAppMessage,
    state: NonNullable<NormalizedWhatsAppReceipt['state']>,
    timestamp: Date,
  ): Prisma.WhatsAppMessageUpdateInput | null {
    const data: Prisma.WhatsAppMessageUpdateInput = {};

    if (state === 'READ') {
      if (message.status !== 'READ') {
        data.status = 'READ';
      }

      if (!message.readAt) {
        data.readAt = timestamp;
      }

      return Object.keys(data).length ? data : null;
    }

    if (message.status !== 'READ' && this.receiptStatusRank(message.status) < 2) {
      data.status = 'DELIVERED';
    }

    if (
      !message.deliveredAt &&
      (!message.readAt || timestamp.getTime() <= message.readAt.getTime())
    ) {
      data.deliveredAt = timestamp;
    }

    return Object.keys(data).length ? data : null;
  }

  private receiptStatusRank(status: WhatsAppMessage['status']) {
    if (status === 'READ') return 3;
    if (status === 'DELIVERED') return 2;
    if (status === 'SENT') return 1;
    if (status === 'PENDING') return 0;
    return -1;
  }

  private async processConversationWebhook(
    connection: WhatsAppConnection,
    normalized: NormalizedWhatsAppMessage & { phone: string },
    clients: Array<{ id: string }>,
  ) {
    const matchedClientId = clients.length === 1 && clients[0] ? clients[0].id : null;

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const existingMessage = await this.findExistingConversationMessage(tx, connection.id, {
          providerMessageId: normalized.messageId,
          requestId: this.webhookRequestIdCandidate(normalized),
        });

        if (existingMessage) {
          this.rememberChatPresenceLidConversation(
            connection.id,
            normalized,
            existingMessage.conversationId,
          );

          if (normalized.direction === 'OUTGOING') {
            const reconciled = await this.reconcileOutgoingConversationMessage(
              tx,
              existingMessage,
              normalized,
            );

            if (this.isManualAttendanceOutbound(reconciled.rawMetadata)) {
              await this.attendanceService?.recordManualOutboundMessage(tx, {
                conversationId: reconciled.conversationId,
                messageId: reconciled.id,
                occurredAt: reconciled.sentAt ?? normalized.messageTimestamp ?? new Date(),
              });
            }

            await this.activatePreparedSuccessorInTransaction(
              tx,
              reconciled.conversationId,
              'OUTBOUND_CONFIRMED',
            );

            return {
              processed: true,
              action: 'outgoing_conversation_message_reconciled',
              conversationId: reconciled.conversationId,
              messageId: reconciled.id,
            };
          }

          return {
            processed: true,
            action: 'duplicate_conversation_message',
            conversationId: existingMessage.conversationId,
            messageId: existingMessage.id,
          };
        }

        const conversation = await this.upsertWebhookConversation(tx, {
          connection,
          normalized,
          matchedClientId,
        });
        await this.tryReconcileConversationContinuity(tx, conversation, null);
        this.rememberChatPresenceLidConversation(connection.id, normalized, conversation.id);
        const sentAt = normalized.messageTimestamp ?? normalized.receivedAt ?? new Date();
        const direction = normalized.direction === 'OUTGOING' ? 'OUTBOUND' : 'INBOUND';
        const messageType = this.toConversationMessageType(normalized.messageType);
        const metadata = this.buildConversationRawMetadata(normalized);
        const media = this.conversationMediaFields(normalized.mediaMetadata);
        const reply = await this.resolveInboundReplyReference(tx, conversation, normalized);
        const message = await this.createConversationMessage(tx, {
          conversation,
          normalized,
          direction,
          messageType,
          sentAt,
          media,
          metadata,
          reply,
        });

        if (message.duplicate) {
          return {
            processed: true,
            action: 'duplicate_conversation_message',
            conversationId: message.conversationId,
            messageId: message.id,
          };
        }

        if (direction === 'INBOUND') {
          await this.attendanceService?.recordInboundMessage(tx, {
            conversationId: conversation.id,
            connectionId: connection.id,
            clientId: conversation.clientId,
            messageId: message.id,
            occurredAt: sentAt,
          });
        }

        await this.activatePreparedSuccessorInTransaction(
          tx,
          conversation.id,
          direction === 'INBOUND' ? 'INBOUND_REAL' : 'OUTBOUND_CONFIRMED',
        );

        await tx.whatsAppConversation.update({
          where: { id: conversation.id },
          data: {
            lastMessageAt: sentAt,
            lastMessagePreview: this.conversationLastMessagePreview(messageType, {
              text: normalized.text,
              mediaFileName: media.mediaFileName,
              ...(normalized.contacts ? { contactCount: normalized.contacts.length } : {}),
            }),
            ...(direction === 'INBOUND'
              ? {
                  unreadCount: { increment: 1 },
                  ...(conversation.status === 'RESOLVED' ? { status: 'OPEN' as const } : {}),
                }
              : {}),
          },
        });

        return {
          processed: true,
          action:
            direction === 'OUTBOUND'
              ? 'external_outgoing_message_persisted'
              : 'conversation_message_persisted',
          conversationId: conversation.id,
          direction,
          messageId: message.id,
        };
      });

      if (result.processed && result.conversationId) {
        if (
          result.action === 'conversation_message_persisted' ||
          result.action === 'external_outgoing_message_persisted'
        ) {
          if (result.direction !== 'INBOUND' && result.direction !== 'OUTBOUND') {
            throw new Error('Direction missing for WhatsApp message.created realtime event.');
          }
          this.emitMessageCreated(result.conversationId, result.messageId, result.direction);
          this.emitConversationUpdated(result.conversationId);
        } else if (result.action === 'outgoing_conversation_message_reconciled') {
          this.emitMessageUpdated(result.conversationId, result.messageId);
          this.emitConversationUpdated(result.conversationId);
        }
      }

      return result;
    } catch (error) {
      if (!this.isDuplicateConversationMessage(error)) {
        throw error;
      }

      const existingMessage = await this.findExistingConversationMessage(
        this.prisma,
        connection.id,
        {
          providerMessageId: normalized.messageId,
          requestId: this.webhookRequestIdCandidate(normalized),
        },
      );

      if (existingMessage) {
        return {
          processed: true,
          action: 'duplicate_conversation_message',
          conversationId: existingMessage.conversationId,
          messageId: existingMessage.id,
        };
      }

      throw error;
    }
  }

  private async createConversationMessage(
    tx: Prisma.TransactionClient,
    input: {
      conversation: WhatsAppConversation;
      normalized: NormalizedWhatsAppMessage & { phone: string };
      direction: 'INBOUND' | 'OUTBOUND';
      messageType: WhatsAppConversationMessageType;
      sentAt: Date;
      media: ReturnType<WhatsAppService['conversationMediaFields']>;
      metadata: Record<string, Prisma.InputJsonValue>;
      reply: {
        replyToMessageId: string | null;
        replyToProviderMessageId: string | null;
        quotedText: string | null;
      };
    },
  ) {
    const message = await tx.whatsAppMessage.create({
      data: buildWhatsAppMessageCreateDataForConversation(input.conversation, {
        provider: 'KIRAGO',
        providerMessageId: input.normalized.messageId,
        requestId: null,
        messageDispatchId: null,
        replyToMessageId: input.reply.replyToMessageId,
        replyToProviderMessageId: input.reply.replyToProviderMessageId,
        quotedText: input.reply.quotedText,
        direction: input.direction,
        type: input.messageType,
        text: this.conversationMessageText(input.messageType, input.normalized.text),
        status: 'SENT',
        sentAt: input.sentAt,
        failedAt: null,
        isFromMe: input.normalized.direction === 'OUTGOING',
        rawMetadata: input.metadata,
        ...input.media,
      }),
      select: { id: true, conversationId: true },
    });

    return { ...message, duplicate: false as const };
  }

  private async resolveInboundReplyReference(
    tx: Prisma.TransactionClient,
    conversation: WhatsAppConversation,
    normalized: NormalizedWhatsAppMessage,
  ) {
    const providerMessageId = normalized.replyContext?.providerMessageId ?? null;

    if (!providerMessageId) {
      return {
        replyToMessageId: null,
        replyToProviderMessageId: null,
        quotedText: null,
      };
    }

    const original = await tx.whatsAppMessage.findFirst({
      where: {
        provider: normalized.provider,
        whatsAppConnectionId: conversation.whatsAppConnectionId,
        conversationId: conversation.id,
        providerMessageId,
      },
      select: {
        id: true,
        type: true,
        text: true,
        mediaFileName: true,
        deletedAt: true,
        deletedForEveryone: true,
      },
    });

    return {
      replyToMessageId: original?.id ?? null,
      replyToProviderMessageId: providerMessageId,
      quotedText:
        this.quotedTextSnapshot(normalized.replyContext?.quotedText) ??
        (original ? this.whatsAppQuotePreview(original) : null),
    };
  }

  private async findExistingConversationMessage(
    tx: WhatsAppMessageLookupClient,
    whatsAppConnectionId: string,
    input: { providerMessageId: string | null; requestId: string | null },
  ) {
    if (input.providerMessageId) {
      const byProviderMessageId = await tx.whatsAppMessage.findFirst({
        where: {
          provider: 'KIRAGO',
          whatsAppConnectionId,
          providerMessageId: input.providerMessageId,
        },
      });

      if (byProviderMessageId) {
        return byProviderMessageId;
      }
    }

    if (!input.requestId) {
      return null;
    }

    return tx.whatsAppMessage.findFirst({
      where: { whatsAppConnectionId, requestId: input.requestId },
    });
  }

  private webhookRequestIdCandidate(normalized: NormalizedWhatsAppMessage) {
    return normalized.direction === 'OUTGOING' ? normalized.messageId : null;
  }

  private async reconcileOutgoingConversationMessage(
    tx: Prisma.TransactionClient,
    existing: WhatsAppMessage,
    normalized: NormalizedWhatsAppMessage & { phone: string },
  ) {
    const normalizedMessageType = this.toConversationMessageType(normalized.messageType);
    const preservesManualMediaType = this.shouldPreserveManualOutboundMediaType(
      existing,
      normalizedMessageType,
    );
    const messageType = preservesManualMediaType ? existing.type : normalizedMessageType;
    const media = this.conversationMediaFields(normalized.mediaMetadata);
    const sentAt = normalized.messageTimestamp ?? normalized.receivedAt ?? new Date();
    const updated = await tx.whatsAppMessage.update({
      where: { id: existing.id },
      data: {
        providerMessageId: existing.providerMessageId ?? normalized.messageId,
        status: 'SENT',
        sentAt: existing.sentAt ?? sentAt,
        failedAt: null,
        ...(messageType === existing.type ? {} : { type: messageType }),
        ...(existing.text === null && !preservesManualMediaType
          ? { text: this.conversationMessageText(messageType, normalized.text) }
          : {}),
        ...(existing.mediaMimeType === null ? { mediaMimeType: media.mediaMimeType } : {}),
        ...(existing.mediaFileName === null ? { mediaFileName: media.mediaFileName } : {}),
        ...(existing.mediaSizeBytes === null ? { mediaSizeBytes: media.mediaSizeBytes } : {}),
        ...(existing.mediaDurationSeconds === null
          ? { mediaDurationSeconds: media.mediaDurationSeconds }
          : {}),
        ...this.reconciledRawMetadataUpdate(existing.rawMetadata, normalized),
      },
    });

    await tx.whatsAppConversation.update({
      where: { id: existing.conversationId },
      data: {
        lastMessageAt: updated.sentAt ?? sentAt,
        lastMessagePreview: this.conversationLastMessagePreview(messageType, {
          text: updated.text,
          mediaFileName: updated.mediaFileName,
          ...(normalized.contacts ? { contactCount: normalized.contacts.length } : {}),
        }),
      },
    });

    return updated;
  }

  private shouldPreserveManualOutboundMediaType(
    existing: WhatsAppMessage,
    normalizedMessageType: WhatsAppConversationMessageType,
  ) {
    return (
      normalizedMessageType === 'TEXT' &&
      (existing.type === 'IMAGE' ||
        existing.type === 'DOCUMENT' ||
        existing.type === 'AUDIO' ||
        existing.type === 'VIDEO' ||
        existing.type === 'STICKER') &&
      this.isManualOutboundMediaMessage(existing)
    );
  }

  private isManualOutboundMediaMessage(message: WhatsAppMessage) {
    const metadata = this.rawMetadataObject(message.rawMetadata);

    return (
      message.direction === 'OUTBOUND' &&
      (metadata.source === 'manual_outbound_media_send' ||
        metadata.source === 'manual_outbound_voice_send' ||
        metadata.source === 'forward') &&
      Boolean(message.mediaMimeType || this.asRecord(metadata.localMedia))
    );
  }

  private isManualOutboundVoiceMessage(
    message: Pick<WhatsAppMessage, 'direction' | 'rawMetadata'>,
  ) {
    const metadata = this.rawMetadataObject(message.rawMetadata);

    return (
      message.direction === 'OUTBOUND' &&
      (metadata.source === 'manual_outbound_voice_send' ||
        (metadata.source === 'forward' && metadata.forwardPtt === true))
    );
  }

  private async upsertWebhookConversation(
    tx: Prisma.TransactionClient,
    input: {
      connection: WhatsAppConnection;
      normalized: NormalizedWhatsAppMessage & { phone: string };
      matchedClientId: string | null;
    },
  ): Promise<WhatsAppConversation> {
    const { connection, normalized, matchedClientId } = input;
    const existing = await this.findWebhookConversationByIdentity(tx, connection.id, normalized);

    if (!existing) {
      const contactName = this.trustedWebhookContactName(normalized, connection);

      return tx.whatsAppConversation.create({
        data: {
          whatsAppConnectionId: connection.id,
          instanceName: normalized.instanceName,
          provider: 'KIRAGO',
          externalInstanceId: normalized.providerUserId,
          clientId: matchedClientId,
          contactName,
          phone: normalized.phone,
          phoneNormalized: normalized.phone,
          phoneE164: normalized.phoneE164 ?? null,
          status: 'OPEN',
        },
      });
    }

    const contactName = this.trustedWebhookContactName(normalized, connection);
    const data: Prisma.WhatsAppConversationUpdateInput = {
      ...(contactName ? { contactName } : {}),
      ...(normalized.instanceName ? { instanceName: normalized.instanceName } : {}),
      ...(normalized.providerUserId ? { externalInstanceId: normalized.providerUserId } : {}),
      ...(normalized.phoneE164 && existing.phoneE164 === null
        ? { phoneE164: normalized.phoneE164 }
        : {}),
      ...(existing.clientId === null && matchedClientId
        ? { client: { connect: { id: matchedClientId } } }
        : {}),
    };

    if (Object.keys(data).length === 0) {
      return existing;
    }

    return tx.whatsAppConversation.update({
      where: { id: existing.id },
      data,
    });
  }

  private async findWebhookConversationByIdentity(
    tx: Prisma.TransactionClient,
    whatsAppConnectionId: string,
    normalized: Pick<NormalizedWhatsAppMessage, 'phone' | 'phoneE164'> & { phone: string },
  ) {
    if (normalized.phoneE164) {
      const canonical = await tx.whatsAppConversation.findFirst({
        where: { whatsAppConnectionId, phoneE164: normalized.phoneE164 },
        orderBy: { createdAt: 'asc' },
      });
      if (canonical) return canonical;
    }

    return tx.whatsAppConversation.findUnique({
      where: {
        whatsAppConnectionId_phoneNormalized: {
          whatsAppConnectionId,
          phoneNormalized: normalized.phone,
        },
      },
    });
  }

  private trustedWebhookContactName(
    normalized: NormalizedWhatsAppMessage,
    connection: Pick<WhatsAppConnection, 'name' | 'providerInstanceName' | 'providerUserId'>,
  ) {
    if (normalized.direction !== 'INCOMING') {
      return null;
    }

    return this.validConversationContactName({
      contactName: normalized.contactName,
      instanceName: normalized.instanceName,
      externalInstanceId: normalized.providerUserId,
      connectionName: connection.name,
      providerInstanceName: connection.providerInstanceName,
      providerUserId: connection.providerUserId,
    });
  }

  private findConnectionForWebhook(
    normalized: Pick<NormalizedKiragoWebhook, 'providerUserId' | 'instanceName'>,
  ) {
    if (normalized.providerUserId) {
      return this.prisma.whatsAppConnection.findFirst({
        where: { provider: 'KIRAGO', providerUserId: normalized.providerUserId },
        orderBy: { createdAt: 'asc' },
      });
    }

    if (!normalized.instanceName) {
      return null;
    }

    const filters: Prisma.WhatsAppConnectionWhereInput[] = [
      { providerInstanceName: normalized.instanceName },
      { name: normalized.instanceName },
    ];

    return this.prisma.whatsAppConnection.findFirst({
      where: { provider: 'KIRAGO', OR: filters },
      orderBy: { createdAt: 'asc' },
    });
  }

  private async findConversationForChatPresence(
    connection: WhatsAppConnection,
    normalized: NormalizedWhatsAppChatPresence,
  ) {
    const phones = this.chatPresencePhoneCandidates(normalized);

    if (phones.length) {
      const conversation = await this.prisma.whatsAppConversation.findFirst({
        where: {
          whatsAppConnectionId: connection.id,
          phoneNormalized: { in: phones },
        },
        orderBy: { updatedAt: 'desc' },
        select: { id: true },
      });

      if (conversation) {
        return conversation;
      }
    }

    const conversationId = await this.findConversationIdForChatPresenceLid(connection, normalized);

    return conversationId ? { id: conversationId } : null;
  }

  private chatPresencePhoneCandidates(normalized: NormalizedWhatsAppChatPresence) {
    const candidates =
      normalized.isFromMe === true
        ? [normalized.recipientAlt, normalized.chat, normalized.senderAlt, normalized.sender]
        : [normalized.senderAlt, normalized.sender, normalized.chat, normalized.recipientAlt];
    const phones = new Set<string>();

    for (const candidate of candidates) {
      const phone = this.tryNormalizeProviderJidPhone(candidate);

      if (!phone) {
        continue;
      }

      this.brazilPhoneMatchingCandidates(phone).forEach((value) => phones.add(value));
    }

    return [...phones];
  }

  private brazilPhoneMatchingCandidates(phoneNormalized: string) {
    const digits = phoneNormalized.replace(/\D/g, '');
    const identity = normalizePhone(`+${digits}`);

    if (identity.status === 'valid' && identity.country !== 'BR') {
      return [identity.digits];
    }

    const normalized =
      identity.status === 'valid' && identity.country === 'BR'
        ? identity.digits
        : digits.startsWith('55')
          ? this.tryNormalizePhone(digits)
          : null;
    if (!normalized) {
      return [];
    }

    const candidates = new Set<string>([normalized]);
    const seedPhones = new Set([phoneNormalized, normalized]);

    for (const seedPhone of seedPhones) {
      const legacyVariant = brazilLegacyMobileVariant(seedPhone);
      if (legacyVariant) {
        candidates.add(legacyVariant);
      }

      const canonicalVariant = brazilCanonicalMobileToLegacyVariant(seedPhone);
      if (canonicalVariant) {
        candidates.add(canonicalVariant);
      }
    }

    return [...candidates];
  }

  private async findConversationIdForChatPresenceLid(
    connection: WhatsAppConnection,
    normalized: NormalizedWhatsAppChatPresence,
  ) {
    const lids = this.chatPresenceLidCandidates(normalized);

    if (!lids.length) {
      return null;
    }

    const cached = this.getCachedChatPresenceLidConversation(connection.id, lids);
    if (cached) {
      return cached;
    }

    const recentMessages = await this.prisma.whatsAppMessage.findMany({
      where: {
        provider: 'KIRAGO',
        whatsAppConnectionId: connection.id,
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        conversationId: true,
        rawMetadata: true,
      },
    });

    for (const message of recentMessages) {
      if (this.rawMetadataHasProviderLid(message.rawMetadata, lids)) {
        for (const lid of lids) {
          this.cacheChatPresenceLidConversation(connection.id, lid, message.conversationId);
        }
        return message.conversationId;
      }
    }

    const lookupKey = this.chatPresenceRemoteLidLookupInFlightKey(connection.id, lids);
    const inFlight = this.chatPresenceRemoteLidLookupInFlight.get(lookupKey);

    if (inFlight) {
      return inFlight;
    }

    const lookup = this.findConversationIdForChatPresenceLidByProviderLookup(
      connection,
      lids,
    ).finally(() => {
      this.chatPresenceRemoteLidLookupInFlight.delete(lookupKey);
    });
    this.chatPresenceRemoteLidLookupInFlight.set(lookupKey, lookup);

    return lookup;
  }

  private async findConversationIdForChatPresenceLidByProviderLookup(
    connection: WhatsAppConnection,
    lids: string[],
  ) {
    const candidates = await this.prisma.whatsAppConversation.findMany({
      where: {
        provider: 'KIRAGO',
        whatsAppConnectionId: connection.id,
      },
      orderBy: { updatedAt: 'desc' },
      take: chatPresenceRemoteLidLookupConversationLimit,
      select: {
        id: true,
        phoneNormalized: true,
      },
    });

    if (!candidates.length) {
      return null;
    }

    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);

    for (const candidate of candidates) {
      const phone = candidate.phoneNormalized;

      if (!phone) {
        continue;
      }

      const cachedLid = this.getCachedChatPresencePhoneLid(connection.id, phone);
      if (cachedLid) {
        if (lids.includes(cachedLid)) {
          this.cacheChatPresenceLidConversation(connection.id, cachedLid, candidate.id);
          return candidate.id;
        }
        continue;
      }

      let resolvedLid: string | null = null;

      try {
        const resolved = await this.provider.resolveUserLid(instanceToken, phone);
        resolvedLid = this.normalizeProviderLid(resolved.lid);
      } catch (error) {
        this.logger.warn(
          `Kirago chat_presence lid_lookup_failed connection=${connection.id} phone=${this.maskPhone(
            phone,
          )} code=${this.safeKiragoProviderCode(error)} message=${this.sanitizeError(error)}`,
        );
        return null;
      }

      if (!resolvedLid) {
        continue;
      }

      this.cacheChatPresencePhoneLid(connection.id, phone, resolvedLid);

      if (lids.includes(resolvedLid)) {
        this.cacheChatPresenceLidConversation(connection.id, resolvedLid, candidate.id);
        return candidate.id;
      }
    }

    return null;
  }

  private chatPresenceLidCandidates(normalized: NormalizedWhatsAppChatPresence) {
    const candidates =
      normalized.isFromMe === true
        ? [normalized.recipientAlt, normalized.chat, normalized.senderAlt, normalized.sender]
        : [normalized.senderAlt, normalized.sender, normalized.chat, normalized.recipientAlt];
    const lids = new Set<string>();

    for (const candidate of candidates) {
      const lid = this.normalizeProviderLid(candidate);

      if (lid) {
        lids.add(lid);
      }
    }

    return [...lids];
  }

  private rememberChatPresenceLidConversation(
    connectionId: string,
    normalized: NormalizedWhatsAppMessage,
    conversationId: string,
  ) {
    if (normalized.direction === 'OUTGOING' || normalized.isGroup) {
      return;
    }

    for (const lid of normalized.providerJids?.lids ?? []) {
      this.cacheChatPresenceLidConversation(connectionId, lid, conversationId);
    }
  }

  private getCachedChatPresenceLidConversation(connectionId: string, lids: string[]) {
    const now = Date.now();

    for (const lid of lids) {
      const key = this.chatPresenceLidCacheKey(connectionId, lid);
      const cached = this.chatPresenceLidConversationCache.get(key);

      if (!cached) {
        continue;
      }

      if (cached.expiresAt <= now) {
        this.chatPresenceLidConversationCache.delete(key);
        continue;
      }

      return cached.conversationId;
    }

    return null;
  }

  private cacheChatPresenceLidConversation(
    connectionId: string,
    lid: string,
    conversationId: string,
  ) {
    const normalizedLid = this.normalizeProviderLid(lid);

    if (!normalizedLid) {
      return;
    }

    this.pruneChatPresenceLidConversationCache();
    this.chatPresenceLidConversationCache.set(
      this.chatPresenceLidCacheKey(connectionId, normalizedLid),
      {
        conversationId,
        expiresAt: Date.now() + chatPresenceLidConversationCacheTtlMs,
      },
    );

    if (this.chatPresenceLidConversationCache.size > chatPresenceLidConversationCacheMaxEntries) {
      const oldestKey = this.chatPresenceLidConversationCache.keys().next().value;
      if (oldestKey) {
        this.chatPresenceLidConversationCache.delete(oldestKey);
      }
    }
  }

  private getCachedChatPresencePhoneLid(connectionId: string, phone: string) {
    const key = this.chatPresencePhoneLidCacheKey(connectionId, phone);
    const cached = this.chatPresencePhoneLidCache.get(key);

    if (!cached) {
      return null;
    }

    if (cached.expiresAt <= Date.now()) {
      this.chatPresencePhoneLidCache.delete(key);
      return null;
    }

    return cached.lid;
  }

  private cacheChatPresencePhoneLid(connectionId: string, phone: string, lid: string) {
    const normalizedLid = this.normalizeProviderLid(lid);

    if (!phone || !normalizedLid) {
      return;
    }

    this.pruneChatPresencePhoneLidCache();
    this.chatPresencePhoneLidCache.set(this.chatPresencePhoneLidCacheKey(connectionId, phone), {
      lid: normalizedLid,
      expiresAt: Date.now() + chatPresenceLidConversationCacheTtlMs,
    });

    if (this.chatPresencePhoneLidCache.size > chatPresenceLidConversationCacheMaxEntries) {
      const oldestKey = this.chatPresencePhoneLidCache.keys().next().value;
      if (oldestKey) {
        this.chatPresencePhoneLidCache.delete(oldestKey);
      }
    }
  }

  private chatPresenceLidCacheKey(connectionId: string, lid: string) {
    const normalizedLid = this.normalizeProviderLid(lid);
    return `${connectionId}:${normalizedLid ?? lid}`;
  }

  private chatPresencePhoneLidCacheKey(connectionId: string, phone: string) {
    return `${connectionId}:${phone}`;
  }

  private chatPresenceRemoteLidLookupInFlightKey(connectionId: string, lids: string[]) {
    return `${connectionId}:${lids.join('|')}`;
  }

  private pruneChatPresenceLidConversationCache() {
    const now = Date.now();

    for (const [key, value] of this.chatPresenceLidConversationCache) {
      if (value.expiresAt <= now) {
        this.chatPresenceLidConversationCache.delete(key);
      }
    }
  }

  private pruneChatPresencePhoneLidCache() {
    const now = Date.now();

    for (const [key, value] of this.chatPresencePhoneLidCache) {
      if (value.expiresAt <= now) {
        this.chatPresencePhoneLidCache.delete(key);
      }
    }
  }

  private rawMetadataHasProviderLid(rawMetadata: Prisma.JsonValue | null, lids: string[]) {
    const metadata = this.rawMetadataObject(rawMetadata);
    if (metadata.isFromMe === true || metadata.isGroup === true) {
      return false;
    }

    const providerJids = this.asRecord(metadata.providerJids);
    const metadataLids = Array.isArray(providerJids?.lids)
      ? providerJids.lids
          .map((value) => this.normalizeProviderLid(value))
          .filter((value): value is string => Boolean(value))
      : [];

    return metadataLids.some((lid) => lids.includes(lid));
  }

  private normalizeProviderLid(value: unknown) {
    if (typeof value !== 'string') {
      return null;
    }

    const raw = value.trim().toLowerCase();
    return raw && /@lid$/i.test(raw) ? raw : null;
  }

  private safeKiragoProviderCode(error: unknown) {
    return error instanceof KiragoProviderError ? error.code : 'unknown';
  }

  private tryNormalizeProviderJidPhone(value: string | null) {
    if (!value) {
      return null;
    }

    const raw = value.trim();

    if (!raw || /@lid$/i.test(raw) || /@g\.us$/i.test(raw)) {
      return null;
    }

    const cleaned = raw.replace(/@s\.whatsapp\.net$/i, '').split(':')[0] ?? raw;
    const digits = cleaned.replace(/\D/g, '');
    const identity = normalizePhone(cleaned.startsWith('+') ? cleaned : `+${digits}`);
    if (identity.status === 'valid') return identity.digits;
    return digits.startsWith('55') ? this.tryNormalizePhone(digits) : null;
  }

  private buildConversationWhere(
    query: ListWhatsAppConversationsDto,
  ): Prisma.WhatsAppConversationWhereInput {
    const where: Prisma.WhatsAppConversationWhereInput = {
      successorLink: { is: null },
      NOT: { successorPreparation: { is: { status: 'PREPARED' } } },
    };

    const attendanceStatus = query.attendanceStatus ?? WhatsAppConversationAttendanceFilter.ACTIVE;
    if (attendanceStatus === WhatsAppConversationAttendanceFilter.ACTIVE) {
      where.attendances = { some: { status: { in: ['PENDING', 'IN_PROGRESS'] } } };
    } else if (
      attendanceStatus === WhatsAppConversationAttendanceFilter.PENDING ||
      attendanceStatus === WhatsAppConversationAttendanceFilter.IN_PROGRESS
    ) {
      where.attendances = { some: { status: attendanceStatus } };
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.whatsAppConnectionId) {
      where.whatsAppConnectionId = query.whatsAppConnectionId;
    }

    if (query.clientId) {
      where.clientId = query.clientId;
    } else if (query.hasClient === true) {
      where.clientId = { not: null };
    } else if (query.hasClient === false) {
      where.clientId = null;
    }

    if (query.unreadOnly) {
      where.unreadCount = { gt: 0 };
    }

    if (query.needsManualFollowUp) {
      where.needsManualFollowUp = true;
    }

    if (query.search) {
      const search = query.search.trim();
      if (!search) {
        return where;
      }

      const canonical = normalizePhone(search);
      const normalizedPhone =
        canonical.status === 'valid' ? canonical.digits : this.tryNormalizePhone(search);
      where.OR = [
        { contactName: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search, mode: 'insensitive' } },
        { client: { name: { contains: search, mode: 'insensitive' } } },
        { client: { phone: { contains: search, mode: 'insensitive' } } },
        ...(normalizedPhone ? [{ phoneNormalized: { contains: normalizedPhone } }] : []),
        ...(normalizedPhone
          ? [{ client: { phoneNormalized: { contains: normalizedPhone } } }]
          : []),
        ...(canonical.status === 'valid' ? [{ phoneE164: canonical.e164 }] : []),
        ...(canonical.status === 'valid' ? [{ client: { phoneE164: canonical.e164 } }] : []),
      ];
    }

    return where;
  }

  private async reconcileConversationContinuityInTransaction(
    tx: Prisma.TransactionClient,
    input: {
      successorConversationId: string;
      actorUserId: string | null;
      apply: boolean;
      successor?: Pick<
        WhatsAppConversation,
        'id' | 'whatsAppConnectionId' | 'clientId' | 'phoneNormalized' | 'phoneE164' | 'createdAt'
      >;
    },
  ): Promise<ConversationContinuityResult> {
    const existingLink = await tx.whatsAppConversationContinuity.findUnique({
      where: { successorConversationId: input.successorConversationId },
      select: { predecessorConversationId: true },
    });
    if (existingLink) {
      return {
        successorConversationId: input.successorConversationId,
        predecessorConversationId: existingLink.predecessorConversationId,
        status: 'ALREADY_LINKED',
        reason: 'ALREADY_LINKED',
      };
    }

    const successor =
      input.successor ??
      (await tx.whatsAppConversation.findUnique({
        where: { id: input.successorConversationId },
        select: {
          id: true,
          whatsAppConnectionId: true,
          clientId: true,
          phoneNormalized: true,
          phoneE164: true,
          createdAt: true,
        },
      }));

    if (!successor) throw new NotFoundException('Conversa WhatsApp sucessora nao encontrada.');
    if (!successor.clientId) {
      return {
        successorConversationId: successor.id,
        predecessorConversationId: null,
        status: 'NO_MATCH',
        reason: 'SUCCESSOR_CLIENT_MISSING',
      };
    }

    const successorConnection = await tx.whatsAppConnection.findUnique({
      where: { id: successor.whatsAppConnectionId },
      select: { phone: true },
    });
    const successorBusinessIdentity = this.normalizeBusinessWhatsAppIdentity(
      successorConnection?.phone ?? null,
    );
    if (!successorBusinessIdentity) {
      return {
        successorConversationId: successor.id,
        predecessorConversationId: null,
        status: 'NO_MATCH',
        reason: 'SUCCESSOR_BUSINESS_IDENTITY_MISSING_OR_INVALID',
      };
    }

    const candidates = await tx.whatsAppConversation.findMany({
      where: {
        id: { not: successor.id },
        whatsAppConnectionId: { not: successor.whatsAppConnectionId },
        phoneNormalized: successor.phoneNormalized,
        clientId: successor.clientId,
        createdAt: { lt: successor.createdAt },
        successorLink: { is: null },
        attendances: { none: { status: { in: ['PENDING', 'IN_PROGRESS'] } } },
        ...(successor.phoneE164
          ? { OR: [{ phoneE164: successor.phoneE164 }, { phoneE164: null }] }
          : { phoneE164: null }),
      },
      select: {
        id: true,
        phoneE164: true,
        whatsAppConnection: { select: { phone: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 2,
    });

    if (candidates.length === 0) {
      return {
        successorConversationId: successor.id,
        predecessorConversationId: null,
        status: 'NO_MATCH',
        reason: 'NO_SAFE_PREDECESSOR',
      };
    }
    if (candidates.length > 1) {
      return {
        successorConversationId: successor.id,
        predecessorConversationId: null,
        status: 'AMBIGUOUS',
        reason: 'AMBIGUOUS_PREDECESSOR',
      };
    }

    const predecessor = candidates[0];
    if (!predecessor) {
      throw new Error('Continuity candidate disappeared unexpectedly.');
    }
    if (
      predecessor.phoneE164 &&
      successor.phoneE164 &&
      predecessor.phoneE164 !== successor.phoneE164
    ) {
      return {
        successorConversationId: successor.id,
        predecessorConversationId: null,
        status: 'NO_MATCH',
        reason: 'CONTACT_IDENTITY_MISMATCH',
      };
    }
    const predecessorBusinessIdentity = this.normalizeBusinessWhatsAppIdentity(
      predecessor.whatsAppConnection.phone,
    );
    if (!predecessorBusinessIdentity) {
      return {
        successorConversationId: successor.id,
        predecessorConversationId: predecessor.id,
        status: 'NO_MATCH',
        reason: 'PREDECESSOR_BUSINESS_IDENTITY_MISSING_OR_INVALID',
      };
    }
    if (predecessorBusinessIdentity !== successorBusinessIdentity) {
      return {
        successorConversationId: successor.id,
        predecessorConversationId: predecessor.id,
        status: 'NO_MATCH',
        reason: 'BUSINESS_IDENTITY_MISMATCH',
      };
    }
    if (!input.apply) {
      return {
        successorConversationId: successor.id,
        predecessorConversationId: predecessor.id,
        status: 'ELIGIBLE',
        reason: 'ELIGIBLE',
      };
    }

    try {
      await tx.whatsAppConversationContinuity.create({
        data: {
          predecessorConversationId: predecessor.id,
          successorConversationId: successor.id,
          createdByUserId: input.actorUserId,
        },
      });
      return {
        successorConversationId: successor.id,
        predecessorConversationId: predecessor.id,
        status: 'LINKED',
        reason: 'LINKED',
      };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
        throw error;
      }
      const existing = await tx.whatsAppConversationContinuity.findUnique({
        where: { successorConversationId: successor.id },
        select: { predecessorConversationId: true },
      });
      if (!existing) throw error;
      return {
        successorConversationId: successor.id,
        predecessorConversationId: existing.predecessorConversationId,
        status: 'ALREADY_LINKED',
        reason: 'ALREADY_LINKED',
      };
    }
  }

  private async prepareConversationSuccessorInTransaction(
    tx: Prisma.TransactionClient,
    input: {
      predecessorConversationId: string;
      targetConnection: {
        id: string;
        name: string;
        provider: WhatsAppConnection['provider'];
        providerInstanceName: string | null;
        providerUserId: string | null;
        phone: string | null;
      };
      batchKey: string;
      actorUserId: string;
      apply: boolean;
    },
  ): Promise<ConversationPreparationResult> {
    const existingPreparation = await tx.whatsAppConversationSuccessorPreparation.findUnique({
      where: { predecessorConversationId: input.predecessorConversationId },
      select: {
        id: true,
        successorConversationId: true,
        targetConnectionId: true,
        status: true,
      },
    });
    if (existingPreparation) {
      const samePreparedTarget =
        existingPreparation.status === 'PREPARED' &&
        existingPreparation.targetConnectionId === input.targetConnection.id &&
        Boolean(existingPreparation.successorConversationId);
      return {
        predecessorConversationId: input.predecessorConversationId,
        successorConversationId: existingPreparation.successorConversationId,
        preparationId: existingPreparation.id,
        status: samePreparedTarget ? 'ALREADY_PREPARED' : 'CONFLICT',
        reason: samePreparedTarget ? 'ALREADY_PREPARED' : 'PREPARATION_TERMINAL',
      };
    }

    const predecessor = await tx.whatsAppConversation.findUnique({
      where: { id: input.predecessorConversationId },
      select: {
        id: true,
        whatsAppConnectionId: true,
        instanceName: true,
        clientId: true,
        contactName: true,
        phone: true,
        phoneNormalized: true,
        phoneE164: true,
        createdAt: true,
        client: { select: { id: true, phoneNormalized: true, phoneE164: true } },
        whatsAppConnection: { select: { phone: true } },
        successorLink: { select: { successorConversationId: true } },
        attendances: {
          where: { status: { in: ['PENDING', 'IN_PROGRESS'] } },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!predecessor) {
      return {
        predecessorConversationId: input.predecessorConversationId,
        successorConversationId: null,
        preparationId: null,
        status: 'MANUAL_REVIEW',
        reason: 'PREDECESSOR_NOT_FOUND',
      };
    }
    if (!predecessor.clientId || !predecessor.client) {
      return {
        predecessorConversationId: predecessor.id,
        successorConversationId: null,
        preparationId: null,
        status: 'MANUAL_REVIEW',
        reason: 'CLIENT_MISSING',
      };
    }
    const clientPhoneMatches = predecessor.phoneE164
      ? predecessor.client.phoneE164 === predecessor.phoneE164
      : predecessor.client.phoneNormalized === predecessor.phoneNormalized;
    if (!clientPhoneMatches) {
      return {
        predecessorConversationId: predecessor.id,
        successorConversationId: null,
        preparationId: null,
        status: 'MANUAL_REVIEW',
        reason: 'CLIENT_IDENTITY_MISMATCH',
      };
    }
    if (predecessor.attendances.length > 0) {
      return {
        predecessorConversationId: predecessor.id,
        successorConversationId: null,
        preparationId: null,
        status: 'CONFLICT',
        reason: 'ACTIVE_ATTENDANCE',
      };
    }
    if (predecessor.successorLink) {
      return {
        predecessorConversationId: predecessor.id,
        successorConversationId: predecessor.successorLink.successorConversationId,
        preparationId: null,
        status: 'CONFLICT',
        reason: 'PREDECESSOR_ALREADY_LINKED',
      };
    }
    const predecessorBusinessIdentity = this.normalizeBusinessWhatsAppIdentity(
      predecessor.whatsAppConnection.phone,
    );
    const targetBusinessIdentity = this.normalizeBusinessWhatsAppIdentity(
      input.targetConnection.phone,
    );
    if (
      !predecessorBusinessIdentity ||
      !targetBusinessIdentity ||
      predecessorBusinessIdentity !== targetBusinessIdentity
    ) {
      return {
        predecessorConversationId: predecessor.id,
        successorConversationId: null,
        preparationId: null,
        status: 'CONFLICT',
        reason: 'BUSINESS_IDENTITY_MISMATCH',
      };
    }

    const activeDispatches = await tx.messageDispatch.findMany({
      where: {
        whatsAppConnectionId: input.targetConnection.id,
        phone: {
          in: this.preparedSuccessorGuard.phoneCandidates(predecessor.phoneNormalized),
        },
        status: { in: ['PENDING', 'SCHEDULED', 'PROCESSING'] },
      },
      select: {
        id: true,
        clientId: true,
        receivableId: true,
        origin: true,
        status: true,
        scheduledFor: true,
        nextAttemptAt: true,
        attempts: true,
        providerMessageId: true,
        errorCode: true,
        sentAt: true,
      },
      orderBy: [{ scheduledFor: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: 2,
    });
    const onlyDispatch = activeDispatches.length === 1 ? activeDispatches[0] : null;
    const futureBillingPilotAllowed = Boolean(
      onlyDispatch &&
      this.isFutureBillingPilotDispatchAllowed({
        predecessorConversationId: predecessor.id,
        predecessorClientId: predecessor.clientId,
        dispatch: onlyDispatch,
        now: new Date(),
      }),
    );
    if (activeDispatches.length > 0 && !futureBillingPilotAllowed) {
      return {
        predecessorConversationId: predecessor.id,
        successorConversationId: null,
        preparationId: null,
        status: 'CONFLICT',
        reason: 'ACTIVE_OUTBOUND_DISPATCH',
      };
    }

    const existingSuccessor = await tx.whatsAppConversation.findUnique({
      where: {
        whatsAppConnectionId_phoneNormalized: {
          whatsAppConnectionId: input.targetConnection.id,
          phoneNormalized: predecessor.phoneNormalized,
        },
      },
      select: { id: true },
    });
    if (existingSuccessor) {
      return {
        predecessorConversationId: predecessor.id,
        successorConversationId: existingSuccessor.id,
        preparationId: null,
        status: 'CONFLICT',
        reason: 'SUCCESSOR_ALREADY_EXISTS',
      };
    }
    if (!input.apply) {
      return {
        predecessorConversationId: predecessor.id,
        successorConversationId: null,
        preparationId: null,
        status: 'ELIGIBLE',
        reason: 'ELIGIBLE',
      };
    }

    const successor = await tx.whatsAppConversation.create({
      data: {
        whatsAppConnectionId: input.targetConnection.id,
        instanceName: input.targetConnection.providerInstanceName ?? input.targetConnection.name,
        provider: input.targetConnection.provider,
        externalInstanceId: input.targetConnection.providerUserId,
        clientId: predecessor.clientId,
        contactName: predecessor.contactName,
        phone: predecessor.phone,
        phoneNormalized: predecessor.phoneNormalized,
        phoneE164: predecessor.phoneE164,
        status: 'OPEN',
        unreadCount: 0,
      },
      select: { id: true },
    });
    const preparation = await tx.whatsAppConversationSuccessorPreparation.create({
      data: {
        predecessorConversationId: predecessor.id,
        successorConversationId: successor.id,
        successorConversationSnapshotId: successor.id,
        targetConnectionId: input.targetConnection.id,
        batchKey: input.batchKey,
        idempotencyKey: `${input.batchKey}:${predecessor.id}:${input.targetConnection.id}`,
        status: 'PREPARED',
        createdByUserId: input.actorUserId,
      },
      select: { id: true },
    });

    return {
      predecessorConversationId: predecessor.id,
      successorConversationId: successor.id,
      preparationId: preparation.id,
      status: 'PREPARED',
      reason: 'PREPARED',
    };
  }

  private isFutureBillingPilotDispatchAllowed(input: {
    predecessorConversationId: string;
    predecessorClientId: string;
    dispatch: {
      id: string;
      clientId: string | null;
      receivableId: string | null;
      origin: string;
      status: string;
      scheduledFor: Date | null;
      nextAttemptAt: Date | null;
      attempts: number;
      providerMessageId: string | null;
      errorCode: string | null;
      sentAt: Date | null;
    };
    now: Date;
  }) {
    const configured =
      this.config.get<string>('WHATSAPP_SUCCESSOR_PREPARATION_FUTURE_BILLING_PILOT_ALLOWLIST') ??
      '';
    const allowedPairs = new Set(
      configured
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    );
    const pair = `${input.predecessorConversationId}:${input.dispatch.id}`;
    if (!allowedPairs.has(pair)) return false;

    const minimumLeadTimeMs = 24 * 60 * 60 * 1000;
    const scheduledFor = input.dispatch.scheduledFor?.getTime() ?? Number.NaN;
    const nextAttemptAt = input.dispatch.nextAttemptAt?.getTime() ?? Number.NaN;

    return (
      input.dispatch.origin === 'BILLING' &&
      input.dispatch.status === 'SCHEDULED' &&
      input.dispatch.attempts === 0 &&
      input.dispatch.clientId === input.predecessorClientId &&
      Boolean(input.dispatch.receivableId) &&
      Number.isFinite(scheduledFor) &&
      Number.isFinite(nextAttemptAt) &&
      scheduledFor === nextAttemptAt &&
      scheduledFor - input.now.getTime() >= minimumLeadTimeMs &&
      !input.dispatch.providerMessageId &&
      !input.dispatch.errorCode &&
      !input.dispatch.sentAt
    );
  }

  private normalizeBusinessWhatsAppIdentity(phone: string | null | undefined) {
    if (!phone) return null;
    const trimmed = phone.trim();
    const directIdentity = normalizePhone(trimmed);
    if (directIdentity.status === 'valid') return directIdentity.e164;

    // KiraGo status returns the authenticated JID phone as E.164 digits without the leading +.
    if (!/^\d{8,15}$/.test(trimmed)) return null;
    const providerIdentity = normalizePhone(`+${trimmed}`);
    return providerIdentity.status === 'valid' ? providerIdentity.e164 : null;
  }

  private classifyBusinessWhatsAppIdentity(phone: string | null | undefined) {
    if (!phone?.trim()) return 'MISSING' as const;
    return this.normalizeBusinessWhatsAppIdentity(phone)
      ? ('VALID' as const)
      : ('INVALID' as const);
  }

  private async assertConversationIsCurrentOutboundTarget(
    conversationId: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
    allowPreparedSuccessor = false,
  ) {
    const [link, preparation] = await Promise.all([
      db.whatsAppConversationContinuity.findUnique({
        where: { predecessorConversationId: conversationId },
        select: { successorConversationId: true },
      }),
      db.whatsAppConversationSuccessorPreparation.findUnique({
        where: { successorConversationId: conversationId },
        select: { id: true, status: true },
      }),
    ]);
    if (preparation?.status === 'PREPARED' && !allowPreparedSuccessor) {
      throw new ConflictException({
        code: 'WHATSAPP_PREPARED_SUCCESSOR_CONFIRMATION_REQUIRED',
        message: 'Confirme a continuidade antes de enviar pela conexao ativa.',
      });
    }
    if (!link) return;

    throw new ConflictException({
      code: 'WHATSAPP_CONVERSATION_SUPERSEDED',
      message: 'Esta conversa pertence ao historico e nao aceita novos envios.',
      successorConversationId: link.successorConversationId,
    });
  }

  private async resolveConversationHistoryIds(activeConversationId: string) {
    const ids = [activeConversationId];
    const visited = new Set(ids);
    let currentId = activeConversationId;

    for (let depth = 0; depth <= conversationContinuityMaxDepth; depth += 1) {
      const link = await this.prisma.whatsAppConversationContinuity.findUnique({
        where: { successorConversationId: currentId },
        select: { predecessorConversationId: true },
      });
      if (!link) return ids;
      if (depth === conversationContinuityMaxDepth) {
        throw new ConflictException('Historico WhatsApp excede o limite seguro de continuidade.');
      }
      if (visited.has(link.predecessorConversationId)) {
        throw new ConflictException('Ciclo detectado na continuidade do historico WhatsApp.');
      }
      visited.add(link.predecessorConversationId);
      ids.push(link.predecessorConversationId);
      currentId = link.predecessorConversationId;
    }
    return ids;
  }

  private async activatePreparedSuccessorInTransaction(
    tx: Prisma.TransactionClient,
    successorConversationId: string,
    trigger: 'INBOUND_REAL' | 'OUTBOUND_CONFIRMED',
  ) {
    const preparation = await tx.whatsAppConversationSuccessorPreparation.findUnique({
      where: { successorConversationId },
      select: {
        id: true,
        predecessorConversationId: true,
        status: true,
      },
    });
    if (!preparation || preparation.status !== 'PREPARED') return null;

    const existingLink = await tx.whatsAppConversationContinuity.findFirst({
      where: {
        OR: [
          { predecessorConversationId: preparation.predecessorConversationId },
          { successorConversationId },
        ],
      },
      select: { predecessorConversationId: true, successorConversationId: true },
    });
    if (existingLink) {
      if (
        existingLink.predecessorConversationId !== preparation.predecessorConversationId ||
        existingLink.successorConversationId !== successorConversationId
      ) {
        return tx.whatsAppConversationSuccessorPreparation.update({
          where: { id: preparation.id },
          data: {
            status: 'FAILED',
            failedAt: new Date(),
            failureReason: 'activation_conflicting_continuity_link',
          },
        });
      }
    } else {
      await tx.whatsAppConversationContinuity.create({
        data: {
          predecessorConversationId: preparation.predecessorConversationId,
          successorConversationId,
        },
      });
    }

    return tx.whatsAppConversationSuccessorPreparation.update({
      where: { id: preparation.id },
      data: {
        status: 'ACTIVATED',
        activatedAt: new Date(),
        activationTrigger: trigger,
      },
    });
  }

  private async tryReconcileConversationContinuity(
    tx: Prisma.TransactionClient | PrismaService,
    successor: Pick<
      WhatsAppConversation,
      'id' | 'whatsAppConnectionId' | 'clientId' | 'phoneNormalized' | 'phoneE164' | 'createdAt'
    >,
    actorUserId: string | null,
  ) {
    try {
      const preparation = await tx.whatsAppConversationSuccessorPreparation.findUnique({
        where: { successorConversationId: successor.id },
        select: { status: true },
      });
      if (preparation?.status === 'PREPARED') return null;

      return await this.reconcileConversationContinuityInTransaction(tx, {
        successorConversationId: successor.id,
        successor,
        actorUserId,
        apply: true,
      });
    } catch (error) {
      this.logger.warn(
        `WhatsApp continuity reconciliation deferred conversation=${successor.id} error=${this.sanitizeError(error)}`,
      );
      return null;
    }
  }

  private async requireWhatsAppConnection(connectionId: string) {
    const connection = await this.prisma.whatsAppConnection.findUnique({
      where: { id: connectionId },
      select: { id: true },
    });
    if (!connection) throw new NotFoundException('Conexao WhatsApp nao encontrada.');
    return connection;
  }

  private async requireConversationLabel(connectionId: string, labelId: string) {
    const label = await this.prisma.whatsAppConversationLabel.findFirst({
      where: { id: labelId, whatsAppConnectionId: connectionId },
      select: { id: true, name: true },
    });
    if (!label) throw new NotFoundException('Etiqueta WhatsApp nao encontrada.');
    return label;
  }

  private normalizeConversationLabelDisplayName(value: string) {
    const name = value.trim().replace(/\s+/g, ' ');
    if (!name) throw new BadRequestException('O nome da etiqueta e obrigatorio.');
    return name;
  }

  private normalizeConversationLabelName(value: string) {
    return value.normalize('NFKC').toLocaleLowerCase('pt-BR');
  }

  private throwConversationLabelWriteError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException('Ja existe uma etiqueta com este nome nesta conexao.');
    }
    throw error;
  }

  private async emitLabelConversationUpdates(labelId: string) {
    const assignments = await this.prisma.whatsAppConversationLabelAssignment.findMany({
      where: { labelId },
      select: { conversationId: true },
    });
    for (const assignment of assignments) this.emitConversationUpdated(assignment.conversationId);
  }

  private async findConversationForRead(id: string) {
    return this.prisma.whatsAppConversation.findUnique({
      where: { id },
      include: {
        client: {
          select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
        },
        whatsAppConnection: {
          select: { name: true, providerInstanceName: true, providerUserId: true },
        },
        labelAssignments: {
          select: { label: { select: { id: true, name: true, color: true } } },
          orderBy: { label: { name: 'asc' } },
        },
        attendances: {
          where: { status: { in: ['PENDING', 'IN_PROGRESS'] } },
          select: {
            id: true,
            status: true,
            openedAt: true,
            firstAgentReplyAt: true,
            inboundMessagesCount: true,
            outboundMessagesCount: true,
          },
          orderBy: { openedAt: 'desc' },
          take: 1,
        },
        autoReplyExecutions: {
          where: { status: 'SENT', sentAt: { not: null } },
          select: { id: true, sentAt: true, config: { select: { mode: true } } },
          orderBy: { sentAt: 'desc' },
          take: 1,
        },
      },
    });
  }

  private async getConversationAvatarFromProvider(
    cacheKey: string,
    connection: WhatsAppConnection,
    phone: string,
  ) {
    const inFlight = this.avatarInFlight.get(cacheKey);

    if (inFlight) {
      return inFlight;
    }

    const promise = this.fetchConversationAvatar(connection, phone)
      .then((result) => {
        this.avatarCache.set(cacheKey, {
          ...result,
          expiresAt:
            Date.now() + (result.url ? avatarPositiveCacheTtlMs : avatarNegativeCacheTtlMs),
        });
        return result;
      })
      .catch((error) => {
        this.logger.warn(
          `WhatsApp avatar provider failed conversationConnection=${connection.id} status=${this.sanitizeError(error)}`,
        );
        const result = { url: null };
        this.avatarCache.set(cacheKey, {
          ...result,
          expiresAt: Date.now() + avatarNegativeCacheTtlMs,
        });
        return result;
      })
      .finally(() => {
        this.avatarInFlight.delete(cacheKey);
      });

    this.avatarInFlight.set(cacheKey, promise);
    return promise;
  }

  private async fetchConversationAvatar(connection: WhatsAppConnection, phone: string) {
    const instanceToken = this.encryption.decrypt(connection.providerTokenEncrypted);
    return this.provider.getUserAvatar(instanceToken, { phone, preview: true });
  }

  private presentAvatarResult(result: Pick<GetUserAvatarResult, 'url'>) {
    return {
      available: Boolean(result.url),
      url: result.url ?? null,
    };
  }

  private avatarCacheKey(connectionId: string, phone: string) {
    return `${connectionId}:${phone}`;
  }

  private async findConversationForReadInTransaction(tx: Prisma.TransactionClient, id: string) {
    return tx.whatsAppConversation.findUnique({
      where: { id },
      include: {
        client: {
          select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
        },
        whatsAppConnection: {
          select: { name: true, providerInstanceName: true, providerUserId: true },
        },
        labelAssignments: {
          select: { label: { select: { id: true, name: true, color: true } } },
          orderBy: { label: { name: 'asc' } },
        },
      },
    });
  }

  private async findOrCreateConversationForStart(input: {
    connection: WhatsAppConnection;
    client: {
      id: string;
      name: string;
      phone: string;
      phoneNormalized: string;
      phoneE164?: string | null;
    } | null;
    phone: string;
    phoneE164: string;
    actorUserId: string;
  }): Promise<{
    conversation: WhatsAppConversationForPresenter;
    reusedConversation: boolean;
    clientLinked: boolean;
  }> {
    const { connection, client, phone, phoneE164 } = input;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.whatsAppConversation.findUnique({
        where: {
          whatsAppConnectionId_phoneNormalized: {
            whatsAppConnectionId: connection.id,
            phoneNormalized: phone,
          },
        },
        include: {
          client: {
            select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
          },
          whatsAppConnection: {
            select: { name: true, providerInstanceName: true, providerUserId: true },
          },
          labelAssignments: {
            select: { label: { select: { id: true, name: true, color: true } } },
            orderBy: { label: { name: 'asc' } },
          },
        },
      });

      if (existing) {
        let clientLinked = false;

        if (client && existing.clientId && existing.clientId !== client.id) {
          throw new ConflictException({
            code: 'CONVERSATION_ALREADY_LINKED',
            message: 'Ja existe uma conversa para este telefone vinculada a outro cliente.',
            currentClientId: existing.clientId,
            currentClientName: existing.client?.name ?? null,
          });
        }

        if (client && existing.clientId === null) {
          await this.linkConversationClientInTransaction(tx, {
            conversationId: existing.id,
            client,
            actorUserId: input.actorUserId,
            source: 'START_CONVERSATION',
          });
          clientLinked = true;
        }

        if (existing.status === 'RESOLVED') {
          await tx.whatsAppConversation.update({
            where: { id: existing.id },
            data: { status: 'OPEN' },
          });
        }

        const conversation = await this.findConversationForReadInTransaction(tx, existing.id);

        if (!conversation) {
          throw new NotFoundException('Conversa WhatsApp nao encontrada.');
        }

        return { conversation, reusedConversation: true, clientLinked };
      }

      try {
        const created = await tx.whatsAppConversation.create({
          data: {
            whatsAppConnectionId: connection.id,
            instanceName: connection.name,
            provider: connection.provider,
            externalInstanceId: connection.providerUserId,
            clientId: client?.id ?? null,
            contactName: null,
            phone,
            phoneNormalized: phone,
            phoneE164,
            status: 'OPEN',
            unreadCount: 0,
          },
          include: {
            client: {
              select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
            },
            whatsAppConnection: {
              select: { name: true, providerInstanceName: true, providerUserId: true },
            },
            labelAssignments: {
              select: { label: { select: { id: true, name: true, color: true } } },
              orderBy: { label: { name: 'asc' } },
            },
          },
        });

        return { conversation: created, reusedConversation: false, clientLinked: false };
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
          throw error;
        }

        const raced = await this.findConversationForReadByConnectionAndPhone(tx, {
          connectionId: connection.id,
          phone,
        });

        if (!raced) {
          throw error;
        }

        if (client && raced.clientId && raced.clientId !== client.id) {
          throw new ConflictException({
            code: 'CONVERSATION_ALREADY_LINKED',
            message: 'Ja existe uma conversa para este telefone vinculada a outro cliente.',
            currentClientId: raced.clientId,
            currentClientName: raced.client?.name ?? null,
          });
        }

        return { conversation: raced, reusedConversation: true, clientLinked: false };
      }
    });
  }

  private async findConversationForReadByConnectionAndPhone(
    tx: Prisma.TransactionClient,
    input: { connectionId: string; phone: string },
  ) {
    return tx.whatsAppConversation.findUnique({
      where: {
        whatsAppConnectionId_phoneNormalized: {
          whatsAppConnectionId: input.connectionId,
          phoneNormalized: input.phone,
        },
      },
      include: {
        client: {
          select: { id: true, name: true, phone: true, phoneNormalized: true, phoneE164: true },
        },
        whatsAppConnection: {
          select: { name: true, providerInstanceName: true, providerUserId: true },
        },
        labelAssignments: {
          select: { label: { select: { id: true, name: true, color: true } } },
          orderBy: { label: { name: 'asc' } },
        },
      },
    });
  }

  private async linkConversationClientInTransaction(
    tx: Prisma.TransactionClient,
    input: {
      conversationId: string;
      client: { id: string; name: string };
      actorUserId: string;
      source: 'MANUAL_LINK' | 'START_CONVERSATION';
    },
  ) {
    const updated = await tx.whatsAppConversation.updateMany({
      where: { id: input.conversationId, clientId: null },
      data: { clientId: input.client.id },
    });

    if (updated.count !== 1) {
      const current = await tx.whatsAppConversation.findUnique({
        where: { id: input.conversationId },
        include: { client: { select: { id: true, name: true } } },
      });

      if (!current) {
        throw new NotFoundException('Conversa WhatsApp nao encontrada.');
      }

      if (current.clientId === input.client.id) {
        return;
      }

      throw new ConflictException({
        code: 'CONVERSATION_ALREADY_LINKED',
        message: 'Esta conversa ja esta vinculada a outro cliente.',
        currentClientId: current.clientId,
        currentClientName: current.client?.name ?? null,
      });
    }

    const conversation = await tx.whatsAppConversation.findUnique({
      where: { id: input.conversationId },
      select: {
        id: true,
        phone: true,
        phoneNormalized: true,
        whatsAppConnectionId: true,
      },
    });

    await tx.clientEvent.create({
      data: {
        clientId: input.client.id,
        type: 'CLIENT_UPDATED',
        title:
          input.source === 'START_CONVERSATION'
            ? 'Conversa WhatsApp vinculada ao iniciar atendimento.'
            : 'Conversa WhatsApp vinculada manualmente.',
        description: `Conversa WhatsApp ${conversation?.phoneNormalized ?? input.conversationId} vinculada ao cliente.`,
        metadata: {
          source: input.source,
          conversationId: input.conversationId,
          clientId: input.client.id,
          whatsAppConnectionId: conversation?.whatsAppConnectionId ?? null,
          phone: conversation?.phone ?? null,
          phoneNormalized: conversation?.phoneNormalized ?? null,
        },
        createdByUserId: input.actorUserId,
      },
    });
  }

  private async ensureConversationExists(id: string) {
    const exists = await this.prisma.whatsAppConversation.count({ where: { id } });

    if (!exists) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }
  }

  private async findConversationMessageByRequestId(
    whatsAppConnectionId: string,
    requestId: string,
  ) {
    return this.prisma.whatsAppMessage.findFirst({
      where: { whatsAppConnectionId, requestId },
      orderBy: { createdAt: 'asc' },
    });
  }

  private assertMessageBelongsToConversation(
    message: Pick<WhatsAppMessage, 'conversationId'>,
    conversationId: string,
  ) {
    if (message.conversationId !== conversationId) {
      throw new ConflictException('requestId ja foi usado em outra conversa desta conexao.');
    }
  }

  private async resolveConversationReplyTarget(
    conversation: WhatsAppConversation,
    replyToMessageId: string | undefined,
    participantDigits = conversation.phoneNormalized,
  ): Promise<ResolvedWhatsAppReplyTarget | null> {
    if (!replyToMessageId) {
      return null;
    }

    const message = await this.prisma.whatsAppMessage.findUnique({
      where: { id: replyToMessageId },
      select: {
        id: true,
        conversationId: true,
        whatsAppConnectionId: true,
        provider: true,
        providerMessageId: true,
        type: true,
        text: true,
        mediaFileName: true,
        deletedAt: true,
        deletedForEveryone: true,
      },
    });

    if (!message) {
      throw new NotFoundException('Mensagem citada nao encontrada.');
    }

    if (
      message.conversationId !== conversation.id ||
      message.whatsAppConnectionId !== conversation.whatsAppConnectionId ||
      message.provider !== conversation.provider
    ) {
      throw new BadRequestException('Mensagem citada nao pertence a esta conversa.');
    }

    if (!message.providerMessageId) {
      throw new BadRequestException('Mensagem citada ainda nao possui id do WhatsApp.');
    }

    const quotedText = this.whatsAppQuotePreview(message);

    return {
      message,
      providerReply: {
        stanzaId: message.providerMessageId,
        participant: this.privateConversationParticipantJid(participantDigits),
        quotedText,
      },
      quotedText,
    };
  }

  private async createPendingConversationTextMessage(
    conversation: WhatsAppConversation,
    input: {
      body: string;
      requestId: string;
      replyTarget?: ResolvedWhatsAppReplyTarget | null;
      forwardMetadata?: ForwardMessageMetadata;
    },
  ) {
    try {
      const message = await this.prisma.whatsAppMessage.create({
        data: buildWhatsAppMessageCreateDataForConversation(conversation, {
          provider: 'KIRAGO',
          providerMessageId: null,
          requestId: input.requestId,
          messageDispatchId: null,
          replyToMessageId: input.replyTarget?.message.id ?? null,
          replyToProviderMessageId: input.replyTarget?.message.providerMessageId ?? null,
          quotedText: input.replyTarget?.quotedText ?? null,
          direction: 'OUTBOUND',
          type: 'TEXT',
          text: input.body,
          status: 'PENDING',
          sentAt: null,
          failedAt: null,
          isFromMe: true,
          rawMetadata: input.forwardMetadata
            ? this.forwardRawMetadata(input.forwardMetadata)
            : { source: 'manual_outbound_send' },
          mediaMimeType: null,
          mediaFileName: null,
          mediaSizeBytes: null,
          mediaDurationSeconds: null,
        }),
      });
      return { message, created: true as const };
    } catch (error) {
      if (!this.isDuplicateConversationMessage(error)) {
        throw error;
      }

      const existing = await this.findConversationMessageByRequestId(
        conversation.whatsAppConnectionId,
        input.requestId,
      );

      if (existing) {
        this.assertMessageBelongsToConversation(existing, conversation.id);
        return { message: existing, created: false as const };
      }

      throw error;
    }
  }

  private async createPendingConversationMediaMessage(
    conversation: WhatsAppConversation,
    input: {
      media: PreparedConversationMedia;
      caption: string | null;
      requestId: string;
      replyTarget?: ResolvedWhatsAppReplyTarget | null;
      source?: 'manual_outbound_media_send' | 'manual_outbound_voice_send';
      forwardMetadata?: ForwardMessageMetadata;
    },
  ) {
    const mediaType = input.media.kind;
    const source = input.source ?? 'manual_outbound_media_send';

    try {
      const message = await this.prisma.whatsAppMessage.create({
        data: buildWhatsAppMessageCreateDataForConversation(conversation, {
          provider: 'KIRAGO',
          providerMessageId: null,
          requestId: input.requestId,
          messageDispatchId: null,
          replyToMessageId: input.replyTarget?.message.id ?? null,
          replyToProviderMessageId: input.replyTarget?.message.providerMessageId ?? null,
          quotedText: input.replyTarget?.quotedText ?? null,
          direction: 'OUTBOUND',
          type: mediaType,
          text: input.caption,
          status: 'PENDING',
          sentAt: null,
          failedAt: null,
          isFromMe: true,
          rawMetadata: {
            ...(input.forwardMetadata
              ? this.forwardRawMetadata(input.forwardMetadata)
              : { source }),
            storage: 'transient_request_only',
            retryPolicy: 'select_file_again_after_reload',
          },
          mediaMimeType: input.media.mimeType,
          mediaFileName: input.media.fileName,
          mediaSizeBytes: input.media.sizeBytes,
          mediaDurationSeconds: input.media.durationSeconds,
        }),
      });
      return { message, created: true as const };
    } catch (error) {
      if (!this.isDuplicateConversationMessage(error)) {
        throw error;
      }

      const existing = await this.findConversationMessageByRequestId(
        conversation.whatsAppConnectionId,
        input.requestId,
      );

      if (existing) {
        this.assertMessageBelongsToConversation(existing, conversation.id);
        return { message: existing, created: false as const };
      }

      throw error;
    }
  }

  private async storeOutboundLocalMediaSafely(
    whatsAppConnectionId: string,
    messageId: string,
    media: PreparedConversationMedia,
  ): Promise<{ localMedia: StoredWhatsAppMedia | null; errorMessage: string | null }> {
    try {
      const localMedia = await this.mediaStorage.storeOutboundMedia({
        whatsAppConnectionId,
        messageId,
        buffer: media.buffer,
        mimeType: media.mimeType,
        sizeBytes: media.sizeBytes,
      });

      return { localMedia, errorMessage: null };
    } catch (error) {
      const errorMessage = this.sanitizeError(error);
      this.logger.warn(`Falha ao armazenar midia outbound WhatsApp localmente: ${errorMessage}`);
      return { localMedia: null, errorMessage };
    }
  }

  private async rememberConversationProviderConfirmation(input: {
    messageId: string;
    providerMessageId: string | null;
    rawMetadata: Prisma.InputJsonValue | Prisma.JsonValue | null;
  }) {
    try {
      await this.prisma.whatsAppMessage.update({
        where: { id: input.messageId },
        data: {
          providerMessageId: input.providerMessageId,
          rawMetadata: input.rawMetadata === null ? Prisma.JsonNull : input.rawMetadata,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Falha ao preservar confirmacao provider WhatsApp message=${input.messageId} ${this.prismaErrorLogDetails(
          error,
        )} message=${this.sanitizeError(error)}`,
      );
    }
  }

  private async keepConversationMessagePendingAfterProviderSuccess(input: {
    conversationId: string;
    error: unknown;
    messageId: string;
  }) {
    this.logger.warn(
      `WhatsApp provider confirmou envio, mas persistencia final falhou; mantendo mensagem PENDING para reconciliacao message=${
        input.messageId
      } ${this.prismaErrorLogDetails(input.error)} message=${this.sanitizeError(input.error)}`,
    );

    const current = await this.prisma.whatsAppMessage.findUnique({
      where: { id: input.messageId },
    });

    if (!current) {
      throw input.error;
    }

    this.emitMessageUpdated(input.conversationId, input.messageId);
    return this.presentConversationMessage(current);
  }

  private async keepConversationMessagePendingAfterUncertainProviderResult(input: {
    conversationId: string;
    error: unknown;
    messageId: string;
    source: 'manual_outbound_send' | 'manual_outbound_media_send' | 'manual_outbound_voice_send';
  }) {
    const errorMessage = this.sanitizeError(input.error);
    this.logger.warn(
      `WhatsApp international provider result is uncertain; keeping message PENDING and non-retryable message=${input.messageId} message=${errorMessage}`,
    );

    const current = await this.prisma.whatsAppMessage.findUnique({
      where: { id: input.messageId },
    });
    if (!current) throw input.error;

    const pending = await this.prisma.whatsAppMessage.update({
      where: { id: input.messageId },
      data: {
        status: 'PENDING',
        failedAt: null,
        rawMetadata: {
          ...this.rawMetadataWithError(current.rawMetadata, errorMessage, input.source),
          remoteResult: 'uncertain',
          retryPolicy: 'manual_reconciliation_only',
        },
      },
    });

    this.emitMessageUpdated(input.conversationId, pending.id);
    return this.presentConversationMessage(pending);
  }

  private async deleteLocalMediaQuietly(storageKey: string) {
    try {
      await this.mediaStorage.delete(storageKey);
    } catch (error) {
      this.logger.warn(
        `Falha ao remover midia outbound WhatsApp local apos erro transacional: ${this.sanitizeError(
          error,
        )}`,
      );
    }
  }

  private rawMetadataWithLocalMedia(
    current: Prisma.JsonValue | null,
    localMedia: StoredWhatsAppMedia | null,
    errorMessage: string | null,
  ) {
    const metadata = this.rawMetadataObject(current);

    if (localMedia) {
      return {
        ...metadata,
        localMedia: {
          storageKey: localMedia.storageKey,
          mimeType: localMedia.mimeType,
          sizeBytes: localMedia.sizeBytes,
        },
      } as Prisma.InputJsonValue;
    }

    if (errorMessage) {
      return {
        ...metadata,
        localMediaError: {
          source: 'local_storage',
          message: errorMessage,
        },
      } as Prisma.InputJsonValue;
    }

    return metadata as Prisma.InputJsonValue;
  }

  private forwardRawMetadata(input: ForwardMessageMetadata): Prisma.InputJsonObject {
    return {
      source: 'forward',
      forwardedFromMessageId: input.forwardedFromMessageId,
      forwardedFromConversationId: input.forwardedFromConversationId,
      ...(input.forwardPtt ? { forwardPtt: true } : {}),
    };
  }

  private rawMetadataWithError(
    current: Prisma.JsonValue | null,
    errorMessage: string,
    fallbackSource: string,
  ): Prisma.InputJsonObject {
    const metadata = this.rawMetadataObject(current);

    return {
      source: typeof metadata.source === 'string' ? metadata.source : fallbackSource,
      ...metadata,
      errorMessage,
    };
  }

  private retryRawMetadata(
    current: Prisma.JsonValue | null,
    input: {
      retryAttemptId: string;
      retryStatus: 'PENDING' | 'PROVIDER_CONFIRMED' | 'SENT' | 'FAILED';
      errorMessage?: string;
    },
  ) {
    const metadata = this.rawMetadataObject(current);

    return {
      ...metadata,
      ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
      retry: {
        attemptId: input.retryAttemptId,
        status: input.retryStatus,
        at: new Date().toISOString(),
      },
    } as Prisma.InputJsonValue;
  }

  private async prepareRetryConversationMessage(
    message: WhatsAppMessage & { conversation: WhatsAppConversation },
  ): Promise<{
    send: (
      instanceToken: string,
      requestId: string,
    ) => Promise<{ providerMessageId: string | null }>;
  }> {
    if (message.type === 'TEXT') {
      const body = message.text?.trim();

      if (!body) {
        throw new UnprocessableEntityException({
          code: 'WHATSAPP_RETRY_CONTENT_UNAVAILABLE',
          message: 'Conteudo original indisponivel para reenviar.',
        });
      }

      const reply = message.replyToProviderMessageId
        ? {
            stanzaId: message.replyToProviderMessageId,
            participant: this.privateConversationParticipantJid(message.conversation),
            quotedText: message.quotedText,
          }
        : undefined;

      return {
        send: (instanceToken, requestId) =>
          this.provider.sendText(instanceToken, {
            phone: message.conversation.phoneNormalized,
            body,
            requestId,
            ...(reply ? { reply } : {}),
          }),
      };
    }

    const downloadType = this.supportedDownloadMediaType(message.type);
    const localMedia = downloadType
      ? this.localMediaFromRawMetadata(message.rawMetadata, downloadType)
      : null;

    if (!downloadType || !localMedia) {
      throw new UnprocessableEntityException({
        code: this.isManualOutboundVoiceMessage(message)
          ? 'WHATSAPP_RETRY_VOICE_RE_RECORD_REQUIRED'
          : 'WHATSAPP_RETRY_MEDIA_UNAVAILABLE',
        message: this.isManualOutboundVoiceMessage(message)
          ? 'Gravacao original indisponivel para reenviar.'
          : 'Arquivo original indisponivel para reenviar.',
      });
    }

    const buffer = await this.mediaStorage.read(localMedia.storageKey);

    if (!buffer) {
      throw new UnprocessableEntityException({
        code: 'WHATSAPP_RETRY_MEDIA_FILE_MISSING',
        message: 'Arquivo nao disponivel para reenviar.',
      });
    }

    const dataUrl = this.localMediaDataUrl(downloadType, localMedia.mimeType, buffer);

    if (downloadType === 'IMAGE') {
      return {
        send: (instanceToken, requestId) =>
          this.provider.sendImage(instanceToken, {
            phone: message.conversation.phoneNormalized,
            imageDataUrl: dataUrl,
            caption: message.text,
            requestId,
          }),
      };
    }

    if (downloadType === 'AUDIO') {
      return {
        send: (instanceToken, requestId) =>
          this.provider.sendAudio(instanceToken, {
            phone: message.conversation.phoneNormalized,
            audioDataUrl: dataUrl,
            mimeType: localMedia.mimeType,
            seconds: message.mediaDurationSeconds,
            ptt: this.isManualOutboundVoiceMessage(message),
            requestId,
          }),
      };
    }

    if (downloadType === 'DOCUMENT') {
      return {
        send: (instanceToken, requestId) =>
          this.provider.sendDocument(instanceToken, {
            phone: message.conversation.phoneNormalized,
            documentDataUrl: dataUrl,
            fileName: message.mediaFileName || 'arquivo',
            requestId,
          }),
      };
    }

    if (downloadType === 'VIDEO') {
      return {
        send: (instanceToken, requestId) =>
          this.provider.sendVideo(instanceToken, {
            phone: message.conversation.phoneNormalized,
            videoDataUrl: dataUrl,
            caption: message.text,
            mimeType: localMedia.mimeType,
            requestId,
          }),
      };
    }

    if (downloadType === 'STICKER') {
      return {
        send: (instanceToken, requestId) =>
          this.provider.sendSticker(instanceToken, {
            phone: message.conversation.phoneNormalized,
            sticker: dataUrl,
            requestId,
          }),
      };
    }

    throw new UnprocessableEntityException({
      code: 'WHATSAPP_RETRY_TYPE_UNSUPPORTED',
      message: 'Tipo de mensagem nao suportado para reenvio.',
    });
  }

  private localMediaDataUrl(type: DownloadMediaType, mimeType: string, buffer: Buffer) {
    const dataMimeType = type === 'DOCUMENT' ? 'application/octet-stream' : mimeType;

    return `data:${dataMimeType};base64,${buffer.toString('base64')}`;
  }

  private isWebpBuffer(buffer: Buffer) {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }

  private parseConversationMediaKind(value: string | undefined) {
    if (value === undefined || value.trim() === '') {
      return null;
    }

    const normalized = value.trim().toUpperCase();

    if (normalized === 'STICKER') {
      return 'STICKER' as const;
    }

    throw new BadRequestException('Tipo de midia WhatsApp invalido.');
  }

  private prepareConversationMedia(
    file: ConversationMediaUploadFile | undefined,
    requestedKind: 'STICKER' | null = null,
  ) {
    if (!file) {
      throw new BadRequestException('Arquivo obrigatorio.');
    }

    if (!file.buffer?.length) {
      throw new BadRequestException('Arquivo vazio.');
    }

    const sizeBytes = file.size || file.buffer.length;
    const mimeType = file.mimetype;
    const safeMimeType = this.normalizeMediaMimeType(mimeType);
    const safeFileName = this.sanitizeMediaFileName(file.originalname);
    const fileExtension = this.mediaFileExtension(safeFileName);
    const isVideoFile =
      Boolean(safeMimeType && allowedVideoMimeTypes.has(safeMimeType)) ||
      allowedVideoExtensions.has(fileExtension);
    const maxBytes = isVideoFile
      ? WhatsAppService.conversationVideoMaxBytes
      : WhatsAppService.conversationMediaMaxBytes;

    if (sizeBytes > maxBytes) {
      throw new BadRequestException(
        isVideoFile
          ? 'Vídeo excede o limite de 50 MB permitido para envio por WhatsApp.'
          : 'Arquivo excede o limite de 10 MB permitido.',
      );
    }

    if (
      allowedVideoExtensions.has(fileExtension) &&
      (!safeMimeType || !allowedVideoMimeTypes.has(safeMimeType))
    ) {
      throw new BadRequestException('MIME nao permitido para envio de midia WhatsApp.');
    }

    if (
      allowedDocumentExtensions.has(fileExtension) &&
      !this.isAllowedOutboundDocument(safeMimeType, fileExtension)
    ) {
      throw new BadRequestException('MIME nao permitido para envio de midia WhatsApp.');
    }

    if (requestedKind === 'STICKER') {
      if (!safeMimeType || !allowedStickerMimeTypes.has(safeMimeType) || fileExtension !== 'webp') {
        throw new BadRequestException('Figurinha deve ser um arquivo WEBP valido.');
      }

      return {
        kind: 'STICKER' as const,
        dataUrl: `data:${mimeType};base64,${file.buffer.toString('base64')}`,
        buffer: file.buffer,
        mimeType,
        fileName: safeFileName,
        sizeBytes,
        durationSeconds: null,
      };
    }

    if (safeMimeType && allowedImageMimeTypes.has(safeMimeType)) {
      return {
        kind: 'IMAGE' as const,
        dataUrl: `data:${mimeType};base64,${file.buffer.toString('base64')}`,
        buffer: file.buffer,
        mimeType,
        fileName: safeFileName,
        sizeBytes,
        durationSeconds: null,
      };
    }

    if (this.isAllowedOutboundDocument(safeMimeType, fileExtension)) {
      return {
        kind: 'DOCUMENT' as const,
        dataUrl: `data:application/octet-stream;base64,${file.buffer.toString('base64')}`,
        buffer: file.buffer,
        mimeType: safeMimeType || 'application/octet-stream',
        fileName: safeFileName,
        sizeBytes,
        durationSeconds: null,
      };
    }

    if (safeMimeType && allowedAudioMimeTypes.has(safeMimeType)) {
      return {
        kind: 'AUDIO' as const,
        dataUrl: `data:${mimeType};base64,${file.buffer.toString('base64')}`,
        buffer: file.buffer,
        mimeType,
        fileName: safeFileName,
        sizeBytes,
        durationSeconds: null,
      };
    }

    if (safeMimeType && allowedVideoMimeTypes.has(safeMimeType) && fileExtension === 'mp4') {
      return {
        kind: 'VIDEO' as const,
        dataUrl: `data:${mimeType};base64,${file.buffer.toString('base64')}`,
        buffer: file.buffer,
        mimeType,
        fileName: safeFileName,
        sizeBytes,
        durationSeconds: null,
      };
    }

    if (safeMimeType === 'audio/webm') {
      throw new BadRequestException('Formato de audio nao suportado. Envie OGG, MP3 ou M4A.');
    }

    throw new BadRequestException('MIME nao permitido para envio de midia WhatsApp.');
  }

  private async prepareConversationVoiceMedia(
    file: ConversationMediaUploadFile | undefined,
    durationSeconds: string | number | undefined,
  ): Promise<PreparedConversationMedia> {
    this.validateConversationVoiceUpload(file);
    const safeFile = file as ConversationMediaUploadFile;

    try {
      const converted = await this.voiceConversion.convertWebmToOgg({
        buffer: safeFile.buffer,
        mimeType: safeFile.mimetype,
        durationSeconds: this.parseVoiceDurationHint(durationSeconds),
      });
      const duration = this.whatsAppVoiceDurationSeconds(converted.durationSeconds);

      return {
        kind: 'AUDIO',
        dataUrl: `data:audio/ogg;base64,${converted.buffer.toString('base64')}`,
        buffer: converted.buffer,
        mimeType: converted.mimeType,
        fileName: 'voice-note.ogg',
        sizeBytes: converted.sizeBytes,
        durationSeconds: duration,
      };
    } catch (error) {
      throw this.mapVoiceConversionError(error);
    }
  }

  private validateConversationVoiceUpload(file: ConversationMediaUploadFile | undefined) {
    if (!file) {
      throw new BadRequestException('Arquivo obrigatorio.');
    }

    if (!file.buffer?.length) {
      throw new BadRequestException('Arquivo vazio.');
    }

    const sizeBytes = file.size || file.buffer.length;

    if (sizeBytes > WhatsAppService.conversationVoiceMaxBytes) {
      throw new PayloadTooLargeException(
        'Arquivo excede o limite interno do CRM de 5 MB para gravacao de voz.',
      );
    }

    if (!allowedVoiceInputMimeTypes.has(this.normalizeVoiceInputMimeType(file.mimetype))) {
      throw new BadRequestException('MIME nao permitido para gravacao de voz WhatsApp.');
    }
  }

  private parseVoiceDurationHint(value: string | number | undefined) {
    if (value === undefined || value === null || value === '') {
      return null;
    }

    const parsed = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  private whatsAppVoiceDurationSeconds(durationSeconds: number) {
    return Math.min(60, Math.max(1, Math.ceil(durationSeconds)));
  }

  private normalizeVoiceInputMimeType(mimeType: string) {
    return mimeType
      .split(';')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
      .join(';');
  }

  private mapVoiceConversionError(error: unknown) {
    if (!(error instanceof HttpException)) {
      return error;
    }

    const response = error.getResponse();
    const code =
      typeof response === 'string'
        ? response
        : response && typeof response === 'object' && 'message' in response
          ? String((response as { message?: unknown }).message)
          : '';

    if (code === 'VOICE_CONVERSION_TIMEOUT') {
      return new ServiceUnavailableException(code);
    }

    if (code === 'VOICE_CONVERSION_FAILED') {
      return new UnprocessableEntityException(code);
    }

    return error;
  }

  private sanitizeMediaFileName(originalName: string) {
    const rawName = originalName.split(/[\\/]/).pop()?.trim() || 'arquivo';
    const normalized = rawName
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9._ -]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+/, '')
      .slice(0, 120);

    return normalized || 'arquivo';
  }

  private mediaFileExtension(fileName: string) {
    const lastDot = fileName.lastIndexOf('.');

    return lastDot >= 0 ? fileName.slice(lastDot + 1).toLowerCase() : '';
  }

  private isAllowedOutboundDocument(mimeType: string | null, extension: string) {
    if (!allowedDocumentExtensions.has(extension)) {
      return false;
    }

    if (!mimeType || genericDocumentMimeTypes.has(mimeType)) {
      return true;
    }

    return documentMimeTypesByExtension[extension]?.has(mimeType) ?? false;
  }

  private buildPendingContactWhere(
    query: ListWhatsAppPendingContactsDto,
  ): Prisma.WhatsAppPendingContactWhereInput {
    const where: Prisma.WhatsAppPendingContactWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }

    if (query.connectionId) {
      where.whatsAppConnectionId = query.connectionId;
    }

    if (query.search) {
      const search = query.search.trim();
      const canonical = normalizePhone(search);
      const normalizedPhone =
        canonical.status === 'valid' ? canonical.digits : this.tryNormalizePhone(search);
      where.OR = [
        { contactName: { contains: search, mode: 'insensitive' } },
        ...(normalizedPhone ? [{ phoneNormalized: { contains: normalizedPhone } }] : []),
        ...(canonical.status === 'valid' ? [{ phoneE164: canonical.e164 }] : []),
      ];
    }

    if (query.startDate || query.endDate) {
      where.lastContactAt = {
        ...(query.startDate ? { gte: parseBusinessDate(query.startDate) } : {}),
        ...(query.endDate ? { lte: parseBusinessDate(query.endDate) } : {}),
      };
    }

    return where;
  }

  private buildPendingContactOrderBy(query: ListWhatsAppPendingContactsDto) {
    const sortBy = query.sortBy ?? 'lastContactAt';
    const sortDirection = query.sortDirection ?? 'desc';

    return { [sortBy]: sortDirection };
  }

  private pendingContactWebhookUpdate(
    normalized: NormalizedWhatsAppMessage & { phone: string },
  ): Prisma.WhatsAppPendingContactUpdateInput {
    return {
      ...(normalized.phoneE164 ? { phoneE164: normalized.phoneE164 } : {}),
      ...(normalized.contactName ? { contactName: normalized.contactName } : {}),
      lastMessageText: normalized.text,
      lastMessageType: this.toPrismaMessageType(normalized.messageType),
      lastMessageId: normalized.messageId,
      lastContactAt: normalized.messageTimestamp ?? normalized.receivedAt,
      messageCount: { increment: 1 },
    };
  }

  private async ensurePendingContactExists(id: string) {
    const exists = await this.prisma.whatsAppPendingContact.count({ where: { id } });

    if (!exists) {
      throw new NotFoundException('Contato da lista de espera nao encontrado.');
    }
  }

  private optionalTrim(value: string | undefined) {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  }

  private tryNormalizePhone(value: string) {
    try {
      return normalizeBrazilPhone(value);
    } catch {
      return null;
    }
  }

  private assertInternationalWhatsAppOutboundBlocked(
    input:
      | { phone?: string | null; phoneNormalized?: string | null; phoneE164?: string | null }
      | null
      | undefined,
  ) {
    this.resolveWhatsAppOutboundRecipient(input, 'BR_OPERATIONAL');
  }

  private resolveWhatsAppOutboundRecipient(
    input:
      | { phone?: string | null; phoneNormalized?: string | null; phoneE164?: string | null }
      | null
      | undefined,
    operation: WhatsAppOutboundOperation,
  ) {
    const identity = input?.phoneE164?.trim() ? normalizePhone(input.phoneE164) : null;
    const country = identity?.status === 'valid' ? identity.country : null;
    const resolved = resolveWhatsAppOutboundPhone({
      operation,
      globalManualTextEnabled:
        this.config.get<string>('PHONE_GLOBAL_MANUAL_TEXT_ENABLED') === 'true',
      globalMessageActionsEnabled:
        this.config.get<string>('PHONE_GLOBAL_MESSAGE_ACTIONS_ENABLED') === 'true',
      globalManualMediaEnabled:
        this.config.get<string>('PHONE_GLOBAL_MANUAL_MEDIA_ENABLED') === 'true',
      globalManualVoiceEnabled:
        this.config.get<string>('PHONE_GLOBAL_MANUAL_VOICE_ENABLED') === 'true',
      internationalManualTextEnabled:
        this.config.get<string>('PHONE_INTERNATIONAL_MANUAL_SEND_ENABLED') === 'true',
      internationalMessageActionsEnabled:
        this.config.get<string>('PHONE_INTERNATIONAL_MESSAGE_ACTIONS_ENABLED') === 'true',
      internationalManualMediaEnabled: this.internationalManualOperationEnabled(
        country,
        'PHONE_INTERNATIONAL_MANUAL_MEDIA_ENABLED',
        'PHONE_INTERNATIONAL_MANUAL_MEDIA_COUNTRIES',
      ),
      internationalManualVoiceEnabled: this.internationalManualOperationEnabled(
        country,
        'PHONE_INTERNATIONAL_MANUAL_VOICE_ENABLED',
        'PHONE_INTERNATIONAL_MANUAL_VOICE_COUNTRIES',
      ),
      internationalManualPixEnabled:
        this.config.get<string>('PHONE_INTERNATIONAL_MANUAL_PIX_ENABLED') === 'true',
      ...(input?.phone !== undefined ? { phone: input.phone } : {}),
      ...(input?.phoneNormalized !== undefined ? { phoneNormalized: input.phoneNormalized } : {}),
      ...(input?.phoneE164 !== undefined ? { phoneE164: input.phoneE164 } : {}),
    });
    if (resolved.status === 'allowed') return resolved;

    const disabled =
      resolved.reason === 'BLOCKED_FLAG_DISABLED' ||
      resolved.reason === 'BLOCKED_UNSUPPORTED_OPERATION';
    throw new ConflictException({
      code: disabled
        ? 'WHATSAPP_INTERNATIONAL_OUTBOUND_DISABLED'
        : 'WHATSAPP_OUTBOUND_IDENTITY_UNSAFE',
      message: disabled
        ? 'O envio manual internacional esta desabilitado.'
        : 'A identidade telefonica da conversa nao e segura para envio.',
      reason: resolved.reason,
    });
  }

  private internationalManualOperationEnabled(
    country: string | null,
    flagKey: string,
    countriesKey: string,
  ) {
    if (this.config.get<string>(flagKey) !== 'true' || !country) return false;

    const configured = this.config.get<string>(countriesKey) ?? '';
    const countries = configured.split(',').map((value) => value.trim());
    if (!countries.length || countries.some((value) => !/^[A-Z]{2}$/.test(value))) {
      return false;
    }

    return new Set(countries).has(country);
  }

  private assertLinkedClientIdentity(
    conversation: {
      client?: { phoneE164?: string | null } | null;
    },
    conversationE164: string,
    kind:
      | 'BR_OPERATIONAL'
      | 'INTERNATIONAL_MANUAL_TEXT_ALLOWED'
      | 'INTERNATIONAL_MANUAL_ACTION_ALLOWED'
      | 'INTERNATIONAL_MANUAL_MEDIA_ALLOWED'
      | 'INTERNATIONAL_MANUAL_VOICE_ALLOWED'
      | 'INTERNATIONAL_AUTO_REPLY_ALLOWED'
      | 'INTERNATIONAL_MANUAL_PIX_ALLOWED',
  ) {
    if (kind === 'BR_OPERATIONAL' || !conversation.client) return;
    const clientIdentity = conversation.client.phoneE164
      ? normalizePhone(conversation.client.phoneE164)
      : null;
    if (
      clientIdentity?.status !== 'valid' ||
      comparePhoneIdentities(clientIdentity.e164, conversationE164).status !== 'match'
    ) {
      throw new ConflictException({
        code: 'WHATSAPP_OUTBOUND_IDENTITY_MISMATCH',
        message: 'A identidade do cliente diverge da conversa internacional.',
      });
    }
  }

  private async revalidateManualConversationOutbound(input: {
    conversationId: string;
    expectedClientId: string | null;
    expectedConnectionId: string;
    expectedDigits: string;
    operation: WhatsAppOutboundOperation;
  }) {
    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: { id: input.conversationId },
      include: { client: true, whatsAppConnection: true },
    });

    if (!conversation) {
      throw new NotFoundException('Conversa WhatsApp nao encontrada.');
    }

    const recipient = this.resolveWhatsAppOutboundRecipient(conversation, input.operation);
    this.assertLinkedClientIdentity(conversation, recipient.e164, recipient.kind);

    if (
      conversation.whatsAppConnection.status !== 'CONNECTED' ||
      !conversation.whatsAppConnection.connected ||
      !conversation.whatsAppConnection.loggedIn
    ) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta mais operacional.');
    }

    if (
      conversation.clientId !== input.expectedClientId ||
      (conversation.clientId !== null && conversation.client?.id !== conversation.clientId) ||
      conversation.whatsAppConnectionId !== input.expectedConnectionId ||
      conversation.whatsAppConnection.id !== conversation.whatsAppConnectionId ||
      recipient.digits !== input.expectedDigits
    ) {
      throw new ConflictException({
        code: 'WHATSAPP_OUTBOUND_IDENTITY_CHANGED',
        message: 'A identidade da conversa mudou antes do envio. Tente novamente.',
      });
    }

    return { conversation, recipient };
  }

  private async revalidateConversationMessageActionTarget(
    conversationId: string,
    messageId: string,
    expectedProviderMessageId: string,
    expectedClientId?: string | null,
  ) {
    const target = await this.prisma.whatsAppMessage.findFirst({
      where: { id: messageId, conversationId },
      include: {
        conversation: { include: { whatsAppConnection: true, client: true } },
        ...whatsappMessageReplyInclude,
      },
    });
    if (!target) {
      throw new NotFoundException('Mensagem WhatsApp nao encontrada nesta conversa.');
    }

    const conversation = target.conversation;
    const recipient = this.resolveWhatsAppOutboundRecipient(
      conversation,
      'MANUAL_CONVERSATION_ACTION',
    );
    this.assertLinkedClientIdentity(conversation, recipient.e164, recipient.kind);
    const connection = conversation.whatsAppConnection;
    if (
      target.whatsAppConnectionId !== conversation.whatsAppConnectionId ||
      (expectedClientId !== undefined &&
        (conversation.clientId !== expectedClientId ||
          (conversation.clientId !== null && conversation.client?.id !== conversation.clientId))) ||
      target.provider !== conversation.provider ||
      connection.id !== conversation.whatsAppConnectionId ||
      connection.provider !== conversation.provider ||
      target.providerMessageId !== expectedProviderMessageId
    ) {
      throw new ConflictException({
        code: 'WHATSAPP_MESSAGE_ACTION_TARGET_CHANGED',
        message: 'A identidade da mensagem mudou antes da operacao. Tente novamente.',
      });
    }
    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp da conversa nao esta mais operacional.');
    }

    await this.assertConversationIsCurrentOutboundTarget(conversation.id);

    return { connection, conversation, recipient, target };
  }

  private async failPendingConversationMessage(
    messageId: string,
    conversationId: string,
    errorMessage: string,
  ) {
    await this.prisma.whatsAppMessage.update({
      where: { id: messageId },
      data: {
        status: 'FAILED',
        failedAt: new Date(),
        rawMetadata: { source: 'manual_outbound_send', errorMessage },
      },
    });
    this.emitMessageUpdated(conversationId, messageId);
  }

  private resolveKiragoMarkReadPhone(conversationId: string, phoneNormalized: string) {
    const legacyVariant = brazilCanonicalMobileToLegacyVariant(phoneNormalized);

    if (legacyVariant) {
      this.logger.log(`WhatsApp markread conversation=${conversationId} phoneVariant=legacy`);
      return legacyVariant;
    }

    this.logger.log(`WhatsApp markread conversation=${conversationId} phoneVariant=canonical`);
    return phoneNormalized;
  }

  private async findClientsByPhone(phoneNormalized: string) {
    return this.prisma.client.findMany({
      where: { phoneNormalized },
      orderBy: { createdAt: 'asc' },
      take: 2,
    });
  }

  private async hasAmbiguousLegacyInternationalIdentity(
    whatsAppConnectionId: string,
    normalized: Pick<NormalizedWhatsAppMessage, 'phone' | 'phoneE164'> & { phone: string },
  ) {
    if (!normalized.phoneE164) return false;

    const canonical = normalizePhone(normalized.phoneE164);
    if (canonical.status !== 'valid' || canonical.country === 'BR') return false;

    const legacyCorruptedPhone = this.tryNormalizePhone(normalized.phone);
    if (!legacyCorruptedPhone || legacyCorruptedPhone === normalized.phone) return false;

    const [conversations, pendingContacts] = await Promise.all([
      this.prisma.whatsAppConversation.findMany({
        where: {
          whatsAppConnectionId,
          phoneNormalized: legacyCorruptedPhone,
          phoneE164: null,
        },
        select: { id: true },
        take: 1,
      }),
      this.prisma.whatsAppPendingContact.findMany({
        where: {
          whatsAppConnectionId,
          phoneNormalized: legacyCorruptedPhone,
          phoneE164: null,
        },
        select: { id: true },
        take: 1,
      }),
    ]);

    return conversations.length > 0 || pendingContacts.length > 0;
  }

  private async findClientsForIncomingPhone(
    normalized: Pick<NormalizedWhatsAppMessage, 'phone' | 'phoneE164' | 'phoneCountry'> & {
      phone: string;
    },
  ) {
    if (normalized.phoneE164 && normalized.phoneCountry !== 'BR') {
      const canonicalMatches = await this.prisma.client.findMany({
        where: { phoneE164: normalized.phoneE164 },
        orderBy: { createdAt: 'asc' },
        take: 2,
      });
      return canonicalMatches;
    }

    const exactMatches = await this.findClientsByPhone(normalized.phone);

    if (exactMatches.length > 0) {
      return exactMatches;
    }

    const legacyVariant = brazilLegacyMobileVariant(normalized.phone);

    if (legacyVariant) {
      const legacyMatches = await this.findClientsByPhone(legacyVariant);
      if (legacyMatches.length > 0) return legacyMatches;
    }

    if (!normalized.phoneE164) return exactMatches;

    return this.prisma.client.findMany({
      where: { phoneE164: normalized.phoneE164 },
      orderBy: { createdAt: 'asc' },
      take: 2,
    });
  }

  private async createPendingDispatch(input: {
    clientId: string | null;
    clientReferenceId?: string;
    connectionId: string;
    receivableId?: string;
    templateId?: string;
    phone: string;
    body: string;
    requestId: string;
    origin?: MessageDispatchOrigin;
    idempotencyKey?: string;
    dispatchItems?: PixWhatsAppDispatchItem[];
  }) {
    try {
      const dispatch = await this.prisma.messageDispatch.create({
        data: {
          clientId: input.clientId,
          ...(input.clientReferenceId ? { clientReferenceId: input.clientReferenceId } : {}),
          whatsAppConnectionId: input.connectionId,
          phone: input.phone,
          body: input.body,
          requestId: input.requestId,
          origin: input.origin ?? 'MANUAL',
          status: 'PENDING',
          ...(input.receivableId ? { receivableId: input.receivableId } : {}),
          ...(input.templateId ? { templateId: input.templateId } : {}),
          ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
          ...(input.dispatchItems?.length
            ? {
                items: {
                  create: input.dispatchItems,
                },
              }
            : {}),
        },
        include: { client: true, whatsAppConnection: true },
      });

      return { dispatch, created: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.messageDispatch.findUniqueOrThrow({
          where: { requestId: input.requestId },
          include: { client: true, whatsAppConnection: true },
        });
        return { dispatch: existing, created: false };
      }

      throw error;
    }
  }

  private chatPixDispatchScope(conversationId: string, paymentIntentId: string) {
    return `chat-pix:${conversationId}:${paymentIntentId}:`;
  }

  private chatPixProviderAttemptCode(attemptId: string) {
    return `${chatPixProviderAttemptCodePrefix}${attemptId}`;
  }

  private chatPixProviderAttemptMessage(attemptId: string) {
    const startedAt = new Date();
    return JSON.stringify({
      kind: 'CHAT_PIX_PROVIDER_ATTEMPT',
      attemptId,
      startedAt: startedAt.toISOString(),
      remoteOutcomeMayBeUnknown: true,
      retryRequiresConclusiveRemoteNonDelivery: true,
    });
  }

  private parseChatPixResendAuthorization(
    encrypted: string,
    expected: Pick<
      ChatPixResendAuthorization,
      'actorUserId' | 'conversationId' | 'paymentIntentId'
    >,
  ) {
    let authorization: ChatPixResendAuthorization;
    try {
      authorization = JSON.parse(this.encryption.decrypt(encrypted)) as ChatPixResendAuthorization;
    } catch {
      throw new BadRequestException('Autorizacao de reenvio invalida.');
    }
    if (
      authorization.version !== 1 ||
      !authorization.jti ||
      !authorization.priorDispatchId ||
      authorization.actorUserId !== expected.actorUserId ||
      authorization.conversationId !== expected.conversationId ||
      authorization.paymentIntentId !== expected.paymentIntentId ||
      !Number.isFinite(new Date(authorization.expiresAt).getTime())
    ) {
      throw new BadRequestException('Autorizacao de reenvio nao corresponde ao contexto atual.');
    }
    if (new Date(authorization.expiresAt).getTime() <= Date.now()) {
      throw new ConflictException('Autorizacao de reenvio expirada.');
    }
    return authorization;
  }

  private async findConversationPixDispatchState(conversationId: string, paymentIntentId: string) {
    const dispatch = await this.prisma.messageDispatch.findFirst({
      where: {
        requestId: { startsWith: this.chatPixDispatchScope(conversationId, paymentIntentId) },
      },
      orderBy: { createdAt: 'desc' },
    });
    return dispatch ? this.presentConversationPixDispatchState(dispatch) : null;
  }

  private presentConversationPixDispatchState(
    dispatch: Pick<
      MessageDispatch,
      | 'id'
      | 'status'
      | 'errorCode'
      | 'errorMessage'
      | 'providerMessageId'
      | 'createdAt'
      | 'updatedAt'
      | 'sentAt'
    >,
  ) {
    const unfinishedAttempt = dispatch.status === 'PENDING' || dispatch.status === 'PROCESSING';
    const providerMayHaveBeenCalled =
      (dispatch.status === 'FAILED' && dispatch.errorCode === chatPixRemoteOutcomeUnknownCode) ||
      dispatch.status === 'PROCESSING' ||
      dispatch.errorCode?.startsWith(chatPixProviderAttemptCodePrefix) === true;
    const uncertain =
      (dispatch.status === 'FAILED' && dispatch.errorCode === chatPixRemoteOutcomeUnknownCode) ||
      unfinishedAttempt;
    const blocking =
      dispatch.status === 'PENDING' ||
      dispatch.status === 'PROCESSING' ||
      dispatch.status === 'SENT' ||
      (dispatch.status === 'FAILED' && dispatch.errorCode === chatPixRemoteOutcomeUnknownCode) ||
      (dispatch.status === 'IGNORED' && dispatch.errorCode === chatPixResolvedConfirmedSentCode);
    return {
      id: dispatch.id,
      status: dispatch.status,
      errorCode: dispatch.errorCode,
      errorMessage: dispatch.errorMessage,
      providerMessageId: dispatch.providerMessageId,
      createdAt: dispatch.createdAt.toISOString(),
      updatedAt: dispatch.updatedAt.toISOString(),
      sentAt: dispatch.sentAt?.toISOString() ?? null,
      uncertain,
      pendingAbandoned: false,
      blocking,
      canResolve: uncertain,
      canResolveNotSent:
        dispatch.status === 'PENDING' &&
        dispatch.errorCode === chatPixPreProviderReservedCode &&
        !providerMayHaveBeenCalled,
      canResend:
        dispatch.status === 'SENT' ||
        (dispatch.status === 'IGNORED' && dispatch.errorCode === chatPixResolvedConfirmedSentCode),
    };
  }

  private async reserveConversationPixDispatch(input: {
    conversationId: string;
    paymentIntentId: string;
    clientId: string | null;
    clientReferenceId?: string;
    connectionId: string;
    receivableId?: string;
    templateId?: string;
    phone: string;
    body: string;
    requestId: string;
    origin?: MessageDispatchOrigin;
    idempotencyKey?: string;
    dispatchItems?: PixWhatsAppDispatchItem[];
    resendAuthorization?: ChatPixResendAuthorization;
  }) {
    const scope = this.chatPixDispatchScope(input.conversationId, input.paymentIntentId);

    return this.prisma.$transaction(async (tx) => {
      const receivableIds = [
        ...(input.receivableId ? [input.receivableId] : []),
        ...(input.dispatchItems?.map((item) => item.receivableId) ?? []),
      ];
      for (const receivableId of [...new Set(receivableIds)].sort()) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pix:receivable:${receivableId}`}, 0))`;
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;

      if (input.resendAuthorization) {
        const sameRequest = await tx.messageDispatch.findUnique({
          where: { requestId: input.requestId },
          include: { client: true, whatsAppConnection: true },
        });
        if (sameRequest) {
          return { dispatch: sameRequest, created: false };
        }
        if (new Date(input.resendAuthorization.expiresAt).getTime() <= Date.now()) {
          throw new ConflictException('Autorizacao de reenvio expirada.');
        }
        const prior = await tx.messageDispatch.findUnique({
          where: { id: input.resendAuthorization.priorDispatchId },
          select: { id: true, requestId: true, status: true, errorCode: true, createdAt: true },
        });
        const priorIsConfirmedSent =
          prior?.status === 'SENT' ||
          (prior?.status === 'IGNORED' && prior.errorCode === chatPixResolvedConfirmedSentCode);
        if (!prior || !prior.requestId.startsWith(scope) || !priorIsConfirmedSent) {
          throw new ConflictException('Envio anterior nao e mais elegivel para reenvio.');
        }
        const laterBlocking = await tx.messageDispatch.findFirst({
          where: {
            requestId: { startsWith: scope },
            createdAt: { gt: prior.createdAt },
            OR: [
              { status: { in: ['PENDING', 'PROCESSING', 'SENT'] } },
              { status: 'FAILED', errorCode: chatPixRemoteOutcomeUnknownCode },
              { status: 'IGNORED', errorCode: chatPixResolvedConfirmedSentCode },
            ],
          },
          select: { id: true },
        });
        if (laterBlocking) {
          throw new ConflictException(
            'Autorizacao obsoleta: existe envio posterior ou resultado incerto para este PIX.',
          );
        }
      }

      const existingEquivalent = await tx.messageDispatch.findFirst({
        where: {
          requestId: { startsWith: scope },
          ...(input.resendAuthorization
            ? { id: { not: input.resendAuthorization.priorDispatchId } }
            : {}),
          OR: [
            {
              status: {
                in: input.resendAuthorization
                  ? ['PENDING', 'PROCESSING']
                  : ['PENDING', 'PROCESSING', 'SENT'],
              },
            },
            { status: 'FAILED', errorCode: chatPixRemoteOutcomeUnknownCode },
            { status: 'IGNORED', errorCode: chatPixResolvedConfirmedSentCode },
          ],
        },
        orderBy: { createdAt: 'desc' },
        include: { client: true, whatsAppConnection: true },
      });
      if (existingEquivalent) {
        return { dispatch: existingEquivalent, created: false };
      }

      try {
        const dispatch = await tx.messageDispatch.create({
          data: {
            clientId: input.clientId,
            ...(input.clientReferenceId ? { clientReferenceId: input.clientReferenceId } : {}),
            whatsAppConnectionId: input.connectionId,
            phone: input.phone,
            body: input.body,
            requestId: input.requestId,
            origin: input.origin ?? 'MANUAL',
            status: 'PENDING',
            errorCode: chatPixPreProviderReservedCode,
            ...(input.receivableId ? { receivableId: input.receivableId } : {}),
            ...(input.templateId ? { templateId: input.templateId } : {}),
            ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
            ...(input.dispatchItems?.length
              ? {
                  items: {
                    create: input.dispatchItems,
                  },
                }
              : {}),
          },
          include: { client: true, whatsAppConnection: true },
        });
        return { dispatch, created: true };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          const existing = await tx.messageDispatch.findUniqueOrThrow({
            where: { requestId: input.requestId },
            include: { client: true, whatsAppConnection: true },
          });
          return { dispatch: existing, created: false };
        }

        throw error;
      }
    });
  }

  private ensureSentPixWhatsAppConversationMessage(input: {
    connection: WhatsAppConnection;
    context: PixWhatsAppContext;
    dispatch: MessageDispatch & {
      client?: { id: string; name: string; reference: string } | null;
      whatsAppConnection?: { id: string; name: string; provider: string } | null;
    };
    intent: PixPaymentIntentForWhatsApp;
    template: PixWhatsAppTemplateSnapshot;
  }) {
    return this.prisma.$transaction((tx) => this.upsertPixWhatsAppConversationMessage(tx, input));
  }

  private async upsertPixWhatsAppConversationMessage(
    tx: Prisma.TransactionClient,
    input: {
      connection: WhatsAppConnection;
      context: PixWhatsAppContext;
      dispatch: MessageDispatch & {
        client?: { id: string; name: string; reference: string } | null;
        whatsAppConnection?: { id: string; name: string; provider: string } | null;
      };
      intent: PixPaymentIntentForWhatsApp;
      template: PixWhatsAppTemplateSnapshot;
      pixPresentation?: PixWhatsAppPresentationSnapshot;
    },
  ): Promise<PixWhatsAppConversationMessageResult | null> {
    if (input.dispatch.status !== 'SENT') {
      return null;
    }

    const existingByDispatch = await tx.whatsAppMessage.findFirst({
      where: {
        whatsAppConnectionId: input.connection.id,
        messageDispatchId: input.dispatch.id,
      },
    });

    if (existingByDispatch) {
      return {
        id: existingByDispatch.id,
        conversationId: existingByDispatch.conversationId,
        direction: existingByDispatch.direction,
        created: false,
      };
    }

    const existing = await this.findExistingConversationMessage(tx, input.connection.id, {
      providerMessageId: input.dispatch.providerMessageId,
      requestId: input.dispatch.requestId,
    });

    if (existing) {
      const updated = await tx.whatsAppMessage.update({
        where: { id: existing.id },
        data: {
          messageDispatchId: existing.messageDispatchId ?? input.dispatch.id,
          providerMessageId: existing.providerMessageId ?? input.dispatch.providerMessageId,
          status: 'SENT',
          sentAt: existing.sentAt ?? input.dispatch.sentAt ?? new Date(),
          failedAt: null,
          ...(existing.text?.trim() ? {} : { text: this.pixWhatsAppConversationText(input) }),
          ...this.pixWhatsAppRawMetadataUpdate(existing.rawMetadata, input),
        },
      });

      await this.updatePixWhatsAppConversationPreview(tx, updated.conversationId, input, updated);

      return {
        id: updated.id,
        conversationId: updated.conversationId,
        direction: updated.direction,
        created: false,
      };
    }

    const conversation = await this.findOrCreatePixWhatsAppConversation(tx, input);
    const sentAt = input.dispatch.sentAt ?? new Date();

    try {
      const message = await tx.whatsAppMessage.create({
        data: buildWhatsAppMessageCreateDataForConversation(conversation, {
          provider: 'KIRAGO',
          providerMessageId: input.dispatch.providerMessageId,
          requestId: input.dispatch.requestId,
          messageDispatchId: input.dispatch.id,
          replyToMessageId: null,
          replyToProviderMessageId: null,
          quotedText: null,
          direction: 'OUTBOUND',
          type: 'TEXT',
          text: this.pixWhatsAppConversationText(input),
          status: 'SENT',
          sentAt,
          failedAt: null,
          isFromMe: true,
          rawMetadata: this.buildPixWhatsAppRawMetadata(input),
          mediaMimeType: null,
          mediaFileName: null,
          mediaSizeBytes: null,
          mediaDurationSeconds: null,
        }),
      });

      await this.updatePixWhatsAppConversationPreview(tx, conversation.id, input, message);

      return {
        id: message.id,
        conversationId: message.conversationId,
        direction: message.direction,
        created: true,
      };
    } catch (error) {
      if (!this.isDuplicateConversationMessage(error)) {
        throw error;
      }

      const duplicate = await this.findExistingConversationMessage(tx, input.connection.id, {
        providerMessageId: input.dispatch.providerMessageId,
        requestId: input.dispatch.requestId,
      });

      if (!duplicate) {
        throw error;
      }

      return {
        id: duplicate.id,
        conversationId: duplicate.conversationId,
        direction: duplicate.direction,
        created: false,
      };
    }
  }

  private async findOrCreatePixWhatsAppConversation(
    tx: Prisma.TransactionClient,
    input: {
      connection: WhatsAppConnection;
      context: PixWhatsAppContext;
    },
  ) {
    if (input.context.targetConversationId) {
      const target = await tx.whatsAppConversation.findUnique({
        where: { id: input.context.targetConversationId },
      });
      const targetIdentity = target
        ? normalizePhone(target.phoneE164 ?? target.phoneNormalized)
        : null;
      const contextIdentity = normalizePhone(
        input.context.phone.startsWith('+') ? input.context.phone : `+${input.context.phone}`,
      );
      if (
        !target ||
        target.whatsAppConnectionId !== input.connection.id ||
        !targetIdentity ||
        targetIdentity.status !== 'valid' ||
        contextIdentity.status !== 'valid' ||
        comparePhoneIdentities(targetIdentity.e164, contextIdentity.e164).status !== 'match'
      ) {
        throw new ConflictException('A conversa de destino mudou antes do registro do PIX.');
      }
      return target;
    }

    if (input.context.isInternational) {
      const existing = await tx.whatsAppConversation.findUnique({
        where: {
          whatsAppConnectionId_phoneNormalized: {
            whatsAppConnectionId: input.connection.id,
            phoneNormalized: input.context.phone,
          },
        },
      });
      if (!existing || existing.clientId !== input.context.client?.id) {
        throw new ConflictException(
          'Conversa internacional deixou de estar vinculada ao cliente correto.',
        );
      }
      return existing;
    }

    const existing = await this.findConversationByBrazilPhoneCandidates(
      tx,
      input.connection.id,
      input.context.phone,
    );

    if (existing) {
      return existing;
    }

    return tx.whatsAppConversation.create({
      data: {
        whatsAppConnectionId: input.connection.id,
        instanceName: input.connection.providerInstanceName ?? input.connection.name,
        provider: 'KIRAGO',
        externalInstanceId: input.connection.providerUserId,
        clientId: input.context.client?.id ?? null,
        contactName: this.pixWhatsAppContactName(input.context),
        phone: input.context.phone,
        phoneNormalized: input.context.phone,
        status: 'OPEN',
        unreadCount: 0,
      },
    });
  }

  private async findConversationByBrazilPhoneCandidates(
    tx: Prisma.TransactionClient,
    whatsAppConnectionId: string,
    phoneNormalized: string,
  ) {
    const exact = await tx.whatsAppConversation.findUnique({
      where: {
        whatsAppConnectionId_phoneNormalized: {
          whatsAppConnectionId,
          phoneNormalized,
        },
      },
    });

    if (exact) {
      return exact;
    }

    const aliases = this.brazilPhoneMatchingCandidates(phoneNormalized).filter(
      (candidate) => candidate !== phoneNormalized,
    );

    if (!aliases.length) {
      return null;
    }

    const matches = await tx.whatsAppConversation.findMany({
      where: {
        whatsAppConnectionId,
        phoneNormalized: { in: aliases },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    });

    return this.pickBestEquivalentConversation(matches);
  }

  private pickBestEquivalentConversation(conversations: WhatsAppConversation[]) {
    return (
      [...conversations].sort((left, right) => {
        const clientLinkPriority = Number(Boolean(right.clientId)) - Number(Boolean(left.clientId));
        if (clientLinkPriority !== 0) {
          return clientLinkPriority;
        }

        const updatedAtPriority = right.updatedAt.getTime() - left.updatedAt.getTime();
        if (updatedAtPriority !== 0) {
          return updatedAtPriority;
        }

        return left.id.localeCompare(right.id);
      })[0] ?? null
    );
  }

  private async updatePixWhatsAppConversationPreview(
    tx: Prisma.TransactionClient,
    conversationId: string,
    input: {
      dispatch: MessageDispatch;
      template: PixWhatsAppTemplateSnapshot;
    },
    message: Pick<WhatsAppMessage, 'sentAt' | 'text'>,
  ) {
    await tx.whatsAppConversation.update({
      where: { id: conversationId },
      data: {
        lastMessageAt: message.sentAt ?? input.dispatch.sentAt ?? new Date(),
        lastMessagePreview: this.conversationLastMessagePreview('TEXT', {
          text: message.text ?? input.template.body,
        }),
      },
    });
  }

  private pixWhatsAppContactName(context: PixWhatsAppContext) {
    if (context.kind === 'MANUAL_CHARGE') {
      return context.receivable.payerName ?? context.client?.name ?? null;
    }

    return context.client.name;
  }

  private pixWhatsAppConversationText(input: {
    context: PixWhatsAppContext;
    template: PixWhatsAppTemplateSnapshot;
  }) {
    return ['PIX', input.template.body].join('\n').trim();
  }

  private pixWhatsAppRawMetadataUpdate(
    current: Prisma.JsonValue | null,
    input: {
      context: PixWhatsAppContext;
      dispatch: MessageDispatch;
      intent: PixPaymentIntentForWhatsApp;
      template: PixWhatsAppTemplateSnapshot;
      pixPresentation?: PixWhatsAppPresentationSnapshot;
    },
  ): Pick<Prisma.WhatsAppMessageUncheckedUpdateInput, 'rawMetadata'> {
    const currentMetadata = this.rawMetadataObject(current);

    return {
      rawMetadata: {
        ...currentMetadata,
        ...this.buildPixWhatsAppRawMetadata(input),
      },
    };
  }

  private buildPixWhatsAppRawMetadata(input: {
    context: PixWhatsAppContext;
    dispatch: MessageDispatch;
    intent: PixPaymentIntentForWhatsApp;
    template: PixWhatsAppTemplateSnapshot;
    pixPresentation?: PixWhatsAppPresentationSnapshot;
  }) {
    return {
      source: 'pix_whatsapp_send',
      originalType: input.context.deliveryMode.toLowerCase(),
      isFromMe: true,
      paymentIntentId: input.intent.id,
      messageDispatchId: input.dispatch.id,
      paymentProvider: input.intent.provider,
      providerTransactionId: input.intent.providerTransactionId,
      amount: input.intent.amount.toString(),
      pixContext: input.context.kind,
      template: {
        title: input.template.title,
        body: input.template.body,
        button: {
          name: input.template.button.name,
          displayText: input.template.button.buttonParamsJson.display_text ?? null,
        },
      },
      ...(input.pixPresentation ? { pixPresentation: input.pixPresentation } : {}),
      ...input.context.metadata,
    } as Prisma.InputJsonObject;
  }

  private async buildPixWhatsAppContext(
    intent: PixPaymentIntentForWhatsApp,
  ): Promise<PixWhatsAppContext> {
    if (intent.receivable) {
      const receivable = intent.receivable;
      const currentIntent = await this.prisma.paymentIntent.findFirst({
        where: {
          receivableId: receivable.id,
          paymentGroupId: null,
          status: 'WAITING_PAYMENT',
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });

      if (currentIntent?.id !== intent.id) {
        throw new ConflictException('Somente o PIX atual aguardando pagamento pode ser enviado.');
      }

      if (receivable.purpose === 'MANUAL_CHARGE') {
        if (!receivable.payerName || !receivable.payerPhoneNormalized) {
          throw new BadRequestException('Cobranca avulsa sem pagador valido para WhatsApp.');
        }

        const recipient = this.resolveManualPixRecipient(
          receivable.client
            ? {
                phone: receivable.payerPhone,
                phoneNormalized: receivable.payerPhoneNormalized,
                phoneE164: receivable.client.phoneE164,
              }
            : {
                phone: receivable.payerPhone,
                phoneNormalized: receivable.payerPhoneNormalized,
              },
        );

        return {
          kind: 'MANUAL_CHARGE',
          client: receivable.client,
          clientEventClientId: receivable.clientId ?? null,
          receivable,
          phone: recipient.digits,
          isInternational: recipient.international,
          deliveryMode: recipient.deliveryMode,
          dispatchItems: [],
          description: `${this.formatCurrency(intent.amount)} referente a ${receivable.description}.`,
          metadata: {
            receivableId: receivable.id,
            origin: 'MANUAL_CHARGE_PIX',
          },
        };
      }

      const client = receivable.client!;
      const recipient = this.resolveManualPixRecipient(client);

      return {
        kind: 'INDIVIDUAL',
        client,
        clientEventClientId: client.id,
        receivable,
        phone: recipient.digits,
        isInternational: recipient.international,
        deliveryMode: recipient.deliveryMode,
        dispatchItems: [],
        description: `${this.formatCurrency(intent.amount)} referente a ${receivable.description}.`,
        metadata: {
          receivableId: receivable.id,
          origin: 'MANUAL_PIX',
        },
      };
    }

    const paymentGroup = intent.paymentGroup;
    if (!paymentGroup) {
      throw new ConflictException('PIX sem contexto de cobranca valido.');
    }
    const currentIntent = await this.prisma.paymentIntent.findFirst({
      where: {
        paymentGroupId: paymentGroup.id,
        receivableId: null,
        status: 'WAITING_PAYMENT',
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    if (currentIntent?.id !== intent.id) {
      throw new ConflictException(
        'Somente o PIX agrupado atual aguardando pagamento pode ser enviado.',
      );
    }

    const recipient = this.resolveManualPixRecipient(paymentGroup.client);
    const dispatchItems = paymentGroup.items.map((item) => ({
      receivableId: item.receivableId,
      clientReferenceId: item.receivable.clientReferenceId!,
      amount: item.amount,
      dueDate: item.receivable.dueDate,
      referenceSnapshot: item.receivable.clientReference!.reference,
      statusSnapshot: item.receivable.status,
    }));

    return {
      kind: 'GROUPED',
      client: paymentGroup.client,
      clientEventClientId: paymentGroup.client.id,
      paymentGroup,
      phone: recipient.digits,
      isInternational: recipient.international,
      deliveryMode: recipient.deliveryMode,
      dispatchItems,
      description: `${paymentGroup.items.length} contas. Total: ${this.formatCurrency(intent.amount)}.`,
      metadata: {
        paymentGroupId: paymentGroup.id,
        receivableIds: paymentGroup.items.map((item) => item.receivableId),
        itemCount: paymentGroup.items.length,
        origin: 'GROUPED_PIX',
      },
      templateItems: paymentGroup.items.map((item) => ({
        reference: item.receivable.clientReference!.reference,
        amount: item.amount,
      })),
    };
  }

  private resolveManualPixRecipient(input: {
    phone?: string | null;
    phoneNormalized?: string | null;
    phoneE164?: string | null;
  }) {
    const resolved = this.resolveWhatsAppOutboundRecipient(input, 'MANUAL_PIX');
    const identity = normalizePhone(resolved.e164);
    const international = resolved.kind === 'INTERNATIONAL_MANUAL_PIX_ALLOWED';
    const country = identity.status === 'valid' ? identity.country : null;
    return {
      digits: resolved.digits,
      international,
      deliveryMode:
        international && !this.internationalPixButtonsEnabledForCountry(country)
          ? ('TEXT' as const)
          : ('BUTTONS' as const),
    };
  }

  private internationalPixButtonsEnabledForCountry(country: string | null) {
    if (this.config.get<string>('PHONE_INTERNATIONAL_PIX_BUTTONS_ENABLED') !== 'true' || !country) {
      return false;
    }

    const configured = this.config.get<string>('PHONE_INTERNATIONAL_PIX_BUTTONS_COUNTRIES') ?? '';
    const countries = configured.split(',').map((value) => value.trim());
    if (!countries.length || countries.some((value) => !/^[A-Z]{2}$/.test(value))) {
      return false;
    }

    return new Set(countries).has(country);
  }

  private async buildNativePixPaymentInput(
    intent: PixPaymentIntentForWhatsApp,
    context: PixWhatsAppContext,
    template: PixWhatsAppTemplateSnapshot,
  ) {
    if (
      context.deliveryMode !== 'BUTTONS' ||
      !this.nativePixPaymentEnabledForProvider(intent.provider)
    ) {
      return null;
    }

    const environment = intent.providerEnvironment ?? 'PRODUCTION';
    const settings = await this.prisma.paymentProviderWhatsAppPixSettings.findUnique({
      where: {
        provider_environment: {
          provider: intent.provider,
          environment,
        },
      },
    });

    if (!settings?.merchantName?.trim()) {
      throw new ConflictException(
        'Nome do recebedor PIX no WhatsApp nao configurado para este provedor.',
      );
    }

    return buildKiragoPixPayment({
      phone: context.phone,
      body: template.body,
      merchantName: settings.merchantName,
      pixCopyPaste: intent.pixCopyPaste!,
      amount: intent.amount,
      referenceId: intent.id,
      itemName: this.pixWhatsAppItemName(context),
    });
  }

  private nativePixPaymentEnabledForProvider(provider: string) {
    if (this.config.get<string>('WHATSAPP_PIX_PAYMENT_NATIVE_ENABLED') !== 'true') return false;

    const configured = this.config.get<string>('WHATSAPP_PIX_PAYMENT_NATIVE_PROVIDERS') ?? '';
    const providers = configured
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);

    return providers.length > 0 && providers.every((value) => /^[A-Z_]+$/.test(value))
      ? new Set(providers).has(provider)
      : false;
  }

  private pixWhatsAppItemName(context: PixWhatsAppContext) {
    if (context.kind === 'GROUPED') {
      return `Pagamento de ${context.paymentGroup.items.length} cobrancas`;
    }

    return context.receivable.description.trim() || 'Pagamento CRM NOVO';
  }

  private async assertExistingInternationalPixConversation(
    connection: WhatsAppConnection,
    context: PixWhatsAppContext,
  ) {
    if (!context.isInternational) return;
    if (!context.client?.id) {
      throw new ConflictException(
        'PIX internacional exige cliente cadastrado e conversa existente.',
      );
    }

    const conversation = await this.prisma.whatsAppConversation.findUnique({
      where: {
        whatsAppConnectionId_phoneNormalized: {
          whatsAppConnectionId: connection.id,
          phoneNormalized: context.phone,
        },
      },
      include: { client: true },
    });

    if (!conversation || conversation.clientId !== context.client.id) {
      throw new ConflictException(
        'PIX internacional exige conversa existente vinculada ao cliente correto.',
      );
    }

    const resolved = this.resolveWhatsAppOutboundRecipient(conversation, 'MANUAL_PIX');
    if (resolved.digits !== context.phone) {
      throw new ConflictException('Identidade da conversa internacional esta divergente.');
    }
    this.assertLinkedClientIdentity(conversation, resolved.e164, resolved.kind);
  }

  private loadPixPaymentIntent(paymentIntentId: string) {
    return this.prisma.paymentIntent.findUnique({
      where: { id: paymentIntentId },
      include: {
        receivable: {
          include: {
            client: true,
            clientReference: true,
          },
        },
        paymentGroup: {
          include: {
            client: true,
            items: {
              include: {
                receivable: {
                  include: {
                    clientReference: true,
                  },
                },
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    });
  }

  private validatePixIntentForWhatsApp(
    intent: PixPaymentIntentForWhatsApp | null,
  ): asserts intent is PixPaymentIntentForWhatsApp {
    if (!intent) {
      throw new NotFoundException('Intencao de pagamento nao encontrada.');
    }

    if (Boolean(intent.receivable) === Boolean(intent.paymentGroup)) {
      throw new ConflictException('PIX sem contexto de cobranca valido.');
    }

    if (intent.status !== 'WAITING_PAYMENT') {
      throw new ConflictException('Somente PIX aguardando pagamento pode ser enviado.');
    }

    if (!intent.pixCopyPaste) {
      throw new ConflictException('PIX sem copia e cola disponivel.');
    }

    if (intent.receivable) {
      if (intent.receivable.status !== 'PENDENTE') {
        throw new ConflictException('Somente contas pendentes podem receber envio de PIX.');
      }

      if (intent.receivable.purpose === 'MANUAL_CHARGE') {
        if (!intent.receivable.payerPhoneNormalized) {
          throw new BadRequestException('Cobranca avulsa sem telefone valido para WhatsApp.');
        }

        this.resolveManualPixRecipient(
          intent.receivable.client
            ? {
                phone: intent.receivable.payerPhone,
                phoneNormalized: intent.receivable.payerPhoneNormalized,
                phoneE164: intent.receivable.client.phoneE164,
              }
            : {
                phone: intent.receivable.payerPhone,
                phoneNormalized: intent.receivable.payerPhoneNormalized,
              },
        );

        if (!intent.receivable.payerName) {
          throw new BadRequestException('Cobranca avulsa sem pagador valido para WhatsApp.');
        }

        return;
      }

      if (!intent.receivable.client?.phoneNormalized) {
        throw new BadRequestException('Cliente sem WhatsApp cadastrado.');
      }

      return;
    }

    const paymentGroup = intent.paymentGroup;
    if (!paymentGroup) {
      throw new ConflictException('PIX sem contexto de cobranca valido.');
    }

    if (paymentGroup.status !== 'WAITING_PAYMENT') {
      throw new ConflictException('Somente agrupamentos aguardando pagamento podem receber PIX.');
    }

    if (!paymentGroup.client?.phoneNormalized) {
      throw new BadRequestException('Cliente sem WhatsApp cadastrado.');
    }

    if (paymentGroup.items.length === 0) {
      throw new ConflictException('PIX agrupado sem contas vinculadas.');
    }

    if (paymentGroup.items.some((item) => item.receivable.status !== 'PENDENTE')) {
      throw new ConflictException('Somente contas pendentes podem receber envio de PIX.');
    }
  }

  private async createManualChargeWhatsAppAuditEvent(
    tx: Prisma.TransactionClient,
    input: {
      actorUserId: string;
      dispatchId: string;
      intent: PixPaymentIntentForWhatsApp;
      phone: string;
      receivable: NonNullable<PixPaymentIntentForWhatsApp['receivable']>;
    },
  ) {
    const existing = await tx.receivableAuditEvent.findFirst({
      where: {
        receivableId: input.receivable.id,
        paymentIntentId: input.intent.id,
        messageDispatchId: input.dispatchId,
        eventType: 'WHATSAPP_SENT',
      },
      select: { id: true },
    });

    if (existing) {
      return existing;
    }

    return tx.receivableAuditEvent.create({
      data: {
        receivableId: input.receivable.id,
        paymentIntentId: input.intent.id,
        messageDispatchId: input.dispatchId,
        eventType: 'WHATSAPP_SENT',
        actorUserId: input.actorUserId,
        provider: input.intent.provider,
        providerTransactionId: input.intent.providerTransactionId,
        payerNameSnapshot: input.receivable.payerName,
        payerPhoneMasked: this.maskPhone(input.phone),
        metadata: {
          channel: 'WHATSAPP',
          amount: input.intent.amount.toString(),
          dueDate: formatBusinessDate(input.receivable.dueDate),
          origin: 'MANUAL_CHARGE_PIX',
        },
      },
    });
  }

  private async findPrimaryConnection() {
    const active = await this.prisma.whatsAppConnection.findFirst({
      where: { status: { not: 'ERROR' } },
      orderBy: { createdAt: 'desc' },
    });

    if (active) return active;

    return this.prisma.whatsAppConnection.findFirst({ orderBy: { createdAt: 'desc' } });
  }

  private async requireConnection() {
    const connection = await this.findPrimaryConnection();

    if (!connection) {
      throw new NotFoundException('Conexao WhatsApp nao encontrada.');
    }

    return connection;
  }

  private async requireUsableConnectionById(id: string) {
    const connection = await this.prisma.whatsAppConnection.findUnique({ where: { id } });

    if (!connection) {
      throw new NotFoundException('Conexao WhatsApp nao encontrada.');
    }

    if (connection.status !== 'CONNECTED' || !connection.connected || !connection.loggedIn) {
      throw new ConflictException('Conexao WhatsApp selecionada nao esta operacional.');
    }

    return connection;
  }

  private generateInstanceToken() {
    return randomBytes(32).toString('base64url');
  }

  private webhookUrl(customUrl?: string) {
    const configuredUrl =
      customUrl?.trim() || this.config.get<string>('CRM_API_PUBLIC_URL')?.trim();

    if (!configuredUrl) {
      throw new ServiceUnavailableException('CRM_API_PUBLIC_URL nao configurada.');
    }

    let url: URL;

    try {
      url = customUrl?.trim()
        ? new URL(configuredUrl)
        : new URL('/whatsapp/webhook/kirago', configuredUrl);
    } catch {
      throw new BadRequestException('URL publica do webhook WhatsApp invalida.');
    }

    this.ensurePublicHttpsWebhookUrl(url);
    this.appendWebhookToken(url);
    return url.toString();
  }

  private appendWebhookToken(url: URL) {
    const token = this.config.get<string>('KIRAGO_WEBHOOK_TOKEN')?.trim();

    if (token && !url.searchParams.has('kirago_webhook_token')) {
      url.searchParams.set('kirago_webhook_token', token);
    }
  }

  private redactWebhookToken(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.redactWebhookToken(item));
    }

    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          typeof item === 'string' ? this.redactWebhookUrl(item) : this.redactWebhookToken(item),
        ]),
      );
    }

    return typeof value === 'string' ? this.redactWebhookUrl(value) : value;
  }

  private redactWebhookUrl(value: string) {
    try {
      const url = new URL(value);
      if (url.searchParams.has('kirago_webhook_token')) {
        url.searchParams.set('kirago_webhook_token', '[redacted]');
      }
      return url.toString();
    } catch {
      return value.replace(/(kirago_webhook_token=)[^&\s]+/gi, '$1[redacted]');
    }
  }

  private ensurePublicHttpsWebhookUrl(url: URL) {
    if (url.protocol !== 'https:') {
      throw new BadRequestException('Webhook WhatsApp exige URL publica HTTPS.');
    }

    if (this.isLocalOrPrivateHost(url.hostname)) {
      throw new BadRequestException('Webhook WhatsApp nao pode usar localhost ou IP privado.');
    }
  }

  private isLocalOrPrivateHost(hostname: string) {
    const host = hostname.toLowerCase();

    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
      return true;
    }

    if (host === '::1' || host === '[::1]' || host === '0.0.0.0') {
      return true;
    }

    if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) {
      return true;
    }

    const match = host.match(/^172\.(\d{1,2})\./);
    return Boolean(match && Number(match[1]) >= 16 && Number(match[1]) <= 31);
  }

  private providerConnectionName(name: string) {
    const slug = name
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
    return `crm-novo-${slug || 'principal'}-${randomBytes(3).toString('hex')}`;
  }

  private mapStatus(connected: boolean, loggedIn: boolean): WhatsAppConnectionStatus {
    if (connected && loggedIn) return 'CONNECTED';
    if (connected && !loggedIn) return 'QR_REQUIRED';
    return 'DISCONNECTED';
  }

  private async mapProviderError<T>(operation: () => Promise<T>) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof KiragoProviderError) {
        this.throwMappedProviderError(error);
      }

      throw error;
    }
  }

  private async mapConnectionProviderError<T>(
    connection: WhatsAppConnection,
    operation: () => Promise<T>,
  ) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof KiragoProviderError && error.code === 'KIRAGO_INSTANCE_AUTH_FAILED') {
        const remote = await this.mapProviderError(() =>
          this.provider.findRemoteConnection({
            providerUserId: connection.providerUserId,
            instanceName: connection.providerInstanceName ?? connection.name,
          }),
        );

        if (!remote.exists) {
          await this.markConnectionRemoteMissing(connection.id);
          throw new ConflictException(
            'A instancia Kirago desta conexao nao existe mais. Crie uma nova conexao para gerar um novo token sem apagar o historico.',
          );
        }
      }

      if (error instanceof KiragoProviderError) {
        this.throwMappedProviderError(error);
      }

      throw error;
    }
  }

  private throwMappedProviderError(error: KiragoProviderError): never {
    if (error.code === 'KIRAGO_TIMEOUT' || error.code === 'KIRAGO_UNAVAILABLE') {
      throw new ServiceUnavailableException(error.message);
    }

    if (error.code === 'KIRAGO_RATE_LIMITED') {
      throw new ServiceUnavailableException(
        'Limite temporario de envios do WhatsApp atingido. Aguarde antes de tentar novamente.',
      );
    }

    if (error.code === 'KIRAGO_ADMIN_AUTH_FAILED' || error.code === 'KIRAGO_INSTANCE_AUTH_FAILED') {
      throw new ServiceUnavailableException('Falha de autenticacao com provider WhatsApp.');
    }

    throw new BadRequestException(error.message);
  }

  private async markConnectionRemoteMissing(connectionId: string) {
    await this.prisma.whatsAppConnection.update({
      where: { id: connectionId },
      data: {
        status: 'ERROR',
        connected: false,
        loggedIn: false,
        connectedAt: null,
        lastStatusAt: new Date(),
      },
    });
  }

  private isRemoteInstanceMissingConflict(error: unknown) {
    return (
      error instanceof ConflictException &&
      error.message.includes('instancia Kirago desta conexao nao existe mais')
    );
  }

  private presentConnection(connection: WhatsAppConnection) {
    return {
      id: connection.id,
      name: connection.name,
      provider: connection.provider,
      providerUserId: connection.providerUserId,
      phone: connection.phone,
      status: connection.status,
      connected: connection.connected,
      loggedIn: connection.loggedIn,
      webhookConfigured: connection.webhookConfigured,
      groupsAuthorized: connection.groupsAuthorized,
      groupsAuthorizationVersion: connection.groupsAuthorizationVersion,
      groupsAuthorizedAt: connection.groupsAuthorizedAt,
      lastStatusAt: connection.lastStatusAt,
      connectedAt: connection.connectedAt,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    };
  }

  private presentDispatch(
    dispatch: MessageDispatch & {
      client?: { id: string; name: string; reference: string } | null;
      whatsAppConnection?: { id: string; name: string; provider: string } | null;
    },
  ) {
    return {
      id: dispatch.id,
      clientId: dispatch.clientId,
      whatsAppConnectionId: dispatch.whatsAppConnectionId,
      phone: dispatch.phone,
      body: dispatch.body,
      origin: dispatch.origin,
      status: dispatch.status,
      requestId: dispatch.requestId,
      providerMessageId: dispatch.providerMessageId,
      errorMessage: dispatch.errorMessage,
      sentAt: dispatch.sentAt,
      createdAt: dispatch.createdAt,
      updatedAt: dispatch.updatedAt,
      client: dispatch.client
        ? {
            id: dispatch.client.id,
            name: dispatch.client.name,
            reference: dispatch.client.reference,
          }
        : null,
      connection: dispatch.whatsAppConnection
        ? {
            id: dispatch.whatsAppConnection.id,
            name: dispatch.whatsAppConnection.name,
            provider: dispatch.whatsAppConnection.provider,
          }
        : null,
    };
  }

  private presentPixSendResult(
    dispatch: MessageDispatch & {
      client?: { id: string; name: string; reference: string } | null;
      whatsAppConnection?: { id: string; name: string; provider: string } | null;
    },
    success: boolean,
    reused = false,
    errorMessageOverride?: string,
  ) {
    return {
      success,
      dispatchId: dispatch.id,
      messageDispatchId: dispatch.id,
      status: dispatch.status,
      phoneMasked: this.maskPhone(dispatch.phone),
      sentAt: dispatch.sentAt?.toISOString() ?? null,
      createdAt: dispatch.createdAt.toISOString(),
      reused,
      idempotent: reused,
      destinationMasked: this.maskPhone(dispatch.phone),
      providerMessageId: dispatch.providerMessageId,
      errorMessage: errorMessageOverride ?? dispatch.errorMessage,
    };
  }

  private presentConversation(conversation: WhatsAppConversationForPresenter) {
    const contactName = this.validConversationContactName({
      contactName: conversation.contactName,
      instanceName: conversation.instanceName,
      externalInstanceId: conversation.externalInstanceId,
      connectionName: conversation.whatsAppConnection.name,
      providerInstanceName: conversation.whatsAppConnection.providerInstanceName,
      providerUserId: conversation.whatsAppConnection.providerUserId,
    });
    const client = conversation.client
      ? {
          id: conversation.client.id,
          name: conversation.client.name,
          phone: conversation.client.phone,
          phoneNormalized: conversation.client.phoneNormalized,
          phoneE164: conversation.client.phoneE164,
        }
      : null;

    const activeAttendance = conversation.attendances?.[0] ?? null;
    const latestAutoReply = conversation.autoReplyExecutions?.[0] ?? null;
    const attendanceAutoReply =
      activeAttendance &&
      latestAutoReply?.sentAt &&
      latestAutoReply.sentAt >= activeAttendance.openedAt
        ? latestAutoReply
        : null;

    return {
      id: conversation.id,
      whatsAppConnectionId: conversation.whatsAppConnectionId,
      instanceName: conversation.instanceName,
      provider: conversation.provider,
      externalInstanceId: conversation.externalInstanceId,
      client,
      displayName: client?.name ?? conversation.phone,
      contactName,
      phone: conversation.phone,
      phoneNormalized: conversation.phoneNormalized,
      phoneE164: conversation.phoneE164,
      phoneCountry: this.phoneCountry(conversation.phoneE164),
      status: conversation.status,
      lastMessageAt: conversation.lastMessageAt,
      lastMessagePreview: conversation.lastMessagePreview,
      unreadCount: conversation.unreadCount,
      needsManualFollowUp: conversation.needsManualFollowUp,
      lastAutoReplyAt: conversation.lastAutoReplyAt,
      labels: (conversation.labelAssignments ?? []).map(({ label }) => label),
      activeAttendance: activeAttendance
        ? {
            ...activeAttendance,
            autoReply: {
              sent: Boolean(attendanceAutoReply),
              lastSentAt: attendanceAutoReply?.sentAt ?? null,
              mode: attendanceAutoReply?.config.mode ?? null,
              executionId: attendanceAutoReply?.id ?? null,
            },
          }
        : null,
      continuityPreparation: conversation.predecessorPreparation
        ? {
            id: conversation.predecessorPreparation.id,
            status: conversation.predecessorPreparation.status,
            targetConnectionId: conversation.predecessorPreparation.targetConnectionId,
            successorConversationId: conversation.predecessorPreparation.successorConversationId,
          }
        : null,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    };
  }

  private phoneCountry(phoneE164: string | null | undefined) {
    if (!phoneE164) return null;
    const identity = normalizePhone(phoneE164);
    return identity.status === 'valid' ? (identity.country ?? null) : null;
  }

  private validConversationContactName(input: {
    contactName: string | null;
    instanceName: string | null;
    externalInstanceId: string | null;
    connectionName: string | null;
    providerInstanceName: string | null;
    providerUserId: string | null;
  }) {
    const contactName = input.contactName?.trim();

    if (!contactName) {
      return null;
    }

    const normalizedContactName = this.normalizeContactNameComparison(contactName);
    const technicalNames = [
      input.instanceName,
      input.externalInstanceId,
      input.connectionName,
      input.providerInstanceName,
      input.providerUserId,
    ]
      .map((value) => this.normalizeContactNameComparison(value))
      .filter((value): value is string => Boolean(value));

    return normalizedContactName && technicalNames.includes(normalizedContactName)
      ? null
      : contactName;
  }

  private normalizeContactNameComparison(value: string | null | undefined) {
    const normalized = value?.trim().replace(/\s+/g, ' ').toLowerCase();
    return normalized || null;
  }

  private ownReactionKey() {
    return 'crm:self';
  }

  private contactReactionKey() {
    return 'contact';
  }

  private isAllowedReactionEmoji(value: string): value is AllowedWhatsAppReactionEmoji {
    return (allowedWhatsAppReactionEmojis as readonly string[]).includes(value);
  }

  private presentSavedSticker(sticker: {
    id: string;
    mimeType: string;
    createdAt: Date;
    updatedAt: Date;
  }): SavedStickerResult {
    return {
      id: sticker.id,
      mimeType: sticker.mimeType,
      previewUrl: `/whatsapp/saved-stickers/${sticker.id}/media`,
      createdAt: sticker.createdAt,
      updatedAt: sticker.updatedAt,
    };
  }

  private presentConversationMessage(
    message: WhatsAppConversationMessageForPresenter,
    activeConversationId?: string,
  ) {
    const deleted = Boolean(message.deletedAt || message.deletedForEveryone);
    const pixContext = deleted ? null : this.presentPixConversationContext(message);
    const metadata = this.rawMetadataObject(message.rawMetadata);

    return {
      id: message.id,
      conversationId: message.conversationId,
      isHistorical: Boolean(
        activeConversationId && message.conversationId !== activeConversationId,
      ),
      direction: message.direction,
      type: message.type,
      text: deleted ? null : message.text,
      status: message.status,
      sentAt: message.sentAt,
      editedAt: message.editedAt,
      deliveredAt: message.deliveredAt,
      readAt: message.readAt,
      failedAt: message.failedAt,
      deleted,
      deletedAt: message.deletedAt,
      deletedForEveryone: message.deletedForEveryone,
      isFromMe: message.isFromMe,
      isAutoReply: metadata.source === 'auto_reply',
      isForwarded: metadata.source === 'forward',
      providerMessageId: message.providerMessageId,
      replyToMessageId: message.replyToMessageId,
      replyToProviderMessageId: message.replyToProviderMessageId,
      quotedText: deleted ? null : message.quotedText,
      replyTo: message.replyTo
        ? {
            id: message.replyTo.id,
            direction: message.replyTo.direction,
            type: message.replyTo.type,
            text:
              message.replyTo.deletedAt || message.replyTo.deletedForEveryone
                ? null
                : message.replyTo.text,
            mediaFileName:
              message.replyTo.deletedAt || message.replyTo.deletedForEveryone
                ? null
                : message.replyTo.mediaFileName,
            deleted: Boolean(message.replyTo.deletedAt || message.replyTo.deletedForEveryone),
            deletedAt: message.replyTo.deletedAt,
            deletedForEveryone: message.replyTo.deletedForEveryone,
          }
        : null,
      mediaMimeType: deleted ? null : message.mediaMimeType,
      mediaFileName: deleted ? null : message.mediaFileName,
      mediaSizeBytes: deleted ? null : message.mediaSizeBytes,
      mediaDurationSeconds: deleted ? null : message.mediaDurationSeconds,
      contacts: deleted ? [] : this.presentConversationContacts(metadata.contacts),
      reactions: deleted ? [] : this.presentMessageReactions(message.reactions ?? []),
      mediaAvailable: deleted ? false : this.hasAvailableMedia(message),
      retryAction: this.conversationMessageRetryAction(message),
      messageDispatchId: message.messageDispatchId,
      pixContext,
      createdAt: message.createdAt,
    };
  }

  private presentPixConversationContext(message: WhatsAppConversationMessageForPresenter) {
    if (message.direction !== 'OUTBOUND' || !message.isFromMe || message.type !== 'TEXT') {
      return null;
    }

    const metadata = this.rawMetadataObject(message.rawMetadata);

    if (metadata.source !== 'pix_whatsapp_send') {
      return null;
    }

    const paymentIntentId =
      typeof metadata.paymentIntentId === 'string' && metadata.paymentIntentId.trim()
        ? metadata.paymentIntentId.trim()
        : null;

    if (!paymentIntentId) {
      return null;
    }

    const amount =
      typeof metadata.amount === 'string' || typeof metadata.amount === 'number'
        ? String(metadata.amount)
        : null;
    const template = this.asRecord(metadata.template);
    const button = this.asRecord(template?.button);
    const buttonLabel =
      typeof button?.displayText === 'string' && button.displayText.trim()
        ? button.displayText.trim()
        : 'Copiar Chave PIX';

    const presentation = this.asRecord(metadata.pixPresentation);
    const safePresentation =
      presentation?.format === 'PIX_PAYMENT'
        ? this.presentNativePixPresentation(presentation)
        : presentation?.format === 'CTA_COPY'
          ? { format: 'CTA_COPY' as const }
          : null;

    return {
      paymentIntentId,
      amount,
      buttonLabel,
      ...(safePresentation ?? {}),
    };
  }

  private presentNativePixPresentation(presentation: Record<string, unknown>) {
    const merchantName = this.presentPixMetadataString(presentation, 'merchantName', 25);
    const itemName = this.presentPixMetadataString(presentation, 'itemName', 64);
    const referenceId = this.presentPixMetadataString(presentation, 'referenceId', 128);
    const displayText = this.presentPixMetadataString(presentation, 'displayText', 64);

    if (!merchantName || !itemName || !referenceId || !displayText) {
      return null;
    }

    return {
      format: 'PIX_PAYMENT' as const,
      merchantName,
      itemName,
      referenceId,
      displayText,
    };
  }

  private presentPixMetadataString(
    metadata: Record<string, unknown>,
    key: string,
    maxLength: number,
  ) {
    const value = metadata[key];
    if (typeof value !== 'string') return null;

    const normalized = value.trim();
    return normalized && normalized.length <= maxLength ? normalized : null;
  }

  private presentMessageReactions(reactions: WhatsAppMessageReaction[]) {
    return reactions.map((reaction) => ({
      id: reaction.id,
      emoji: reaction.emoji,
      reactorKey: reaction.reactorKey,
      isFromMe: reaction.isFromMe,
      createdAt: reaction.createdAt,
      updatedAt: reaction.updatedAt,
    }));
  }

  private presentConversationMessageSearchResult(
    message: WhatsAppMessage & { conversation: WhatsAppConversationForPresenter },
    term: string,
    conversationOverride?: WhatsAppConversationForPresenter,
    activeConversationId?: string,
  ) {
    const text = message.text ?? '';
    const conversation = conversationOverride ?? message.conversation;

    return {
      message: this.presentConversationMessage(message, activeConversationId),
      conversation: {
        id: conversation.id,
        displayName: this.presentConversation(conversation).displayName,
        phone: conversation.phone,
        phoneNormalized: conversation.phoneNormalized,
        client: conversation.client
          ? {
              id: conversation.client.id,
              name: conversation.client.name,
            }
          : null,
      },
      snippet: this.buildMessageSearchSnippet(text, term),
    };
  }

  private buildMessageSearchSnippet(text: string, term: string) {
    const normalizedText = text.toLocaleLowerCase('pt-BR');
    const normalizedTerm = term.toLocaleLowerCase('pt-BR');
    const index = normalizedText.indexOf(normalizedTerm);

    if (index === -1) {
      return text.length > messageSearchSnippetRadius * 2
        ? `${text.slice(0, messageSearchSnippetRadius * 2).trim()}...`
        : text;
    }

    const start = Math.max(0, index - messageSearchSnippetRadius);
    const end = Math.min(text.length, index + term.length + messageSearchSnippetRadius);
    const prefix = start > 0 ? '...' : '';
    const suffix = end < text.length ? '...' : '';

    return `${prefix}${text.slice(start, end).trim()}${suffix}`;
  }

  private conversationMessageRetryAction(message: WhatsAppConversationMessageForPresenter) {
    if (message.deletedAt || message.deletedForEveryone) {
      return null;
    }

    if (message.direction !== 'OUTBOUND' || message.status !== 'FAILED') {
      return null;
    }

    if (message.type === 'TEXT') {
      return message.text?.trim() ? 'RETRY' : null;
    }

    const type = this.supportedDownloadMediaType(message.type);

    if (type && this.localMediaFromRawMetadata(message.rawMetadata, type)) {
      return 'RETRY';
    }

    if (this.isManualOutboundVoiceMessage(message)) {
      return 'RECORD_AGAIN';
    }

    if (
      message.type === 'IMAGE' ||
      message.type === 'DOCUMENT' ||
      message.type === 'AUDIO' ||
      message.type === 'VIDEO'
    ) {
      return 'SELECT_FILE_AGAIN';
    }

    return null;
  }

  private presentLimitPagination(page: number, limit: number, total: number) {
    const totalPages = Math.ceil(total / limit);
    const hasMore = page < totalPages;

    return {
      page,
      limit,
      total,
      totalPages,
      hasMore,
      nextPage: hasMore ? page + 1 : null,
    };
  }

  private presentMessageCursor(items: WhatsAppConversationMessageForPresenter[], hasMore: boolean) {
    if (!hasMore || !items.length) return null;
    const oldest = items[items.length - 1];
    if (!oldest) return null;
    return {
      createdAt: oldest.createdAt,
      id: oldest.id,
    };
  }

  private presentPendingContact(
    contact: Prisma.WhatsAppPendingContactGetPayload<{
      include: { whatsAppConnection: true; client: true };
    }>,
  ) {
    return {
      id: contact.id,
      whatsAppConnectionId: contact.whatsAppConnectionId,
      phone: contact.phone,
      phoneNormalized: contact.phoneNormalized,
      phoneE164: contact.phoneE164,
      contactName: contact.contactName,
      status: contact.status,
      firstMessageText: contact.firstMessageText,
      lastMessageText: contact.lastMessageText,
      firstMessageType: this.fromPrismaMessageType(contact.firstMessageType),
      lastMessageType: this.fromPrismaMessageType(contact.lastMessageType),
      firstMessageId: contact.firstMessageId,
      lastMessageId: contact.lastMessageId,
      firstContactAt: contact.firstContactAt,
      lastContactAt: contact.lastContactAt,
      messageCount: contact.messageCount,
      clientId: contact.clientId,
      approvedAt: contact.approvedAt,
      ignoredAt: contact.ignoredAt,
      ignoreReason: contact.ignoreReason,
      createdAt: contact.createdAt,
      updatedAt: contact.updatedAt,
      connection: {
        id: contact.whatsAppConnection.id,
        name: contact.whatsAppConnection.name,
        provider: contact.whatsAppConnection.provider,
      },
      client: contact.client
        ? {
            id: contact.client.id,
            name: contact.client.name,
            reference: contact.client.reference,
          }
        : null,
    };
  }

  private presentPendingContactDetail(
    contact: Prisma.WhatsAppPendingContactGetPayload<{
      include: {
        whatsAppConnection: true;
        client: true;
        inboundMessages: { orderBy: { receivedAt: 'desc' }; take: 20 };
      };
    }>,
  ) {
    return {
      ...this.presentPendingContact(contact),
      inboundMessages: contact.inboundMessages.map((message) => ({
        id: message.id,
        providerMessageId: message.providerMessageId,
        phoneNormalized: message.phoneNormalized,
        direction: message.direction,
        messageType: this.fromPrismaMessageType(message.messageType),
        text: message.text,
        messageTimestamp: message.messageTimestamp,
        receivedAt: message.receivedAt,
        contactName: message.contactName,
        mediaMetadata:
          message.messageType === 'CONTACT' || message.messageType === 'CONTACTS'
            ? {
                contacts: this.presentConversationContacts(
                  this.asRecord(message.mediaMetadata)?.contacts,
                ),
              }
            : message.mediaMetadata,
      })),
    };
  }

  private presentApprovedClient(
    client: Prisma.ClientGetPayload<{ include: { plan: true } }>,
    activation?: InitialActivationResult,
  ) {
    return {
      ...client,
      recurringValue: client.recurringValue.toString(),
      dueDate: formatBusinessDate(client.dueDate),
      initialActivation: activation ?? null,
      plan: {
        ...client.plan,
        defaultValue: client.plan.defaultValue.toString(),
      },
    };
  }

  private messagePreview(body: string) {
    return body.length > messagePreviewLimit
      ? `${body.slice(0, messagePreviewLimit).trim()}...`
      : body;
  }

  private renderInitialActivationTemplate(
    content: string,
    context: Record<
      'nome' | 'primeiroNome' | 'valor' | 'vencimento' | 'plano' | 'referencia' | 'pix',
      string
    >,
  ) {
    return content.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, variable: string) => {
      if (variable in context) {
        return context[variable as keyof typeof context];
      }

      return '';
    });
  }

  private firstName(name: string) {
    return name.trim().split(/\s+/)[0] || name.trim();
  }

  private formatDisplayDate(date: Date) {
    const parts = formatBusinessDate(date).split('-');
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  private formatCurrency(value: Prisma.Decimal | number | string) {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
      Number(value),
    );
  }

  private sanitizeError(error: unknown) {
    if (error instanceof Error) {
      return error.message
        .replace(/authorization\s*[:=]\s*bearer\s+[^\s"',;}]+/gi, 'Authorization: [redacted]')
        .replace(/(token|secret|api[_-]?key)\s*[:=]\s*["']?[^"',;}\s]+/gi, '$1=[redacted]')
        .replace(/([?&](?:token|secret|api[_-]?key)=)[^&\s"']+/gi, '$1[redacted]')
        .slice(0, 240);
    }

    return 'Falha ao enviar mensagem WhatsApp.';
  }

  private prismaErrorLogDetails(error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
      return 'prismaCode=unknown';
    }

    const target = Array.isArray(error.meta?.target)
      ? error.meta.target.filter((field): field is string => typeof field === 'string').join(',')
      : null;

    return `prismaCode=${error.code}${target ? ` target=${target}` : ''}`;
  }

  private sanitizePixSendError(error: unknown) {
    if (error instanceof ServiceUnavailableException) {
      const message = error.message;
      if (message.toLowerCase().includes('tempo limite')) {
        return 'Nao foi possivel confirmar o envio. Verifique antes de tentar novamente.';
      }
      return message.slice(0, 240);
    }

    return this.sanitizeError(error);
  }

  private maskPhone(phone: string) {
    const digits = phone.replace(/\D/g, '');
    if (digits.length <= 4) return '****';
    return `${digits.slice(0, 4)}*****${digits.slice(-4)}`;
  }

  private toConversationMessageType(type: NormalizedMessageType): WhatsAppConversationMessageType {
    const map: Record<NormalizedMessageType, WhatsAppConversationMessageType> = {
      text: 'TEXT',
      image: 'IMAGE',
      video: 'VIDEO',
      audio: 'AUDIO',
      document: 'DOCUMENT',
      sticker: 'STICKER',
      location: 'LOCATION',
      live_location: 'LOCATION',
      contact: 'CONTACT',
      contacts: 'CONTACTS',
      reaction: 'UNKNOWN',
      button_response: 'BUTTON',
      list_response: 'BUTTON',
      interactive_response: 'BUTTON',
      unknown: 'UNKNOWN',
    };

    return map[type];
  }

  private hasRenderableWebhookMessageContent(normalized: NormalizedWhatsAppMessage) {
    if (normalized.text?.trim()) {
      return true;
    }

    if (normalized.messageType === 'text') {
      return false;
    }

    return [
      'image',
      'video',
      'audio',
      'document',
      'sticker',
      'location',
      'live_location',
      'contact',
      'contacts',
    ].includes(normalized.messageType);
  }

  private conversationMessageText(type: WhatsAppConversationMessageType, text: string | null) {
    if (type === 'AUDIO') {
      return null;
    }

    return text;
  }

  private conversationLastMessagePreview(
    type: WhatsAppConversationMessageType,
    input: { text: string | null; mediaFileName?: string | null; contactCount?: number },
  ) {
    const text = input.text?.trim();

    if (text) {
      return text.slice(0, messagePreviewLimit);
    }

    if (type === 'IMAGE') return '[Imagem]';
    if (type === 'AUDIO') return '[Audio]';
    if (type === 'DOCUMENT') return input.mediaFileName || '[Documento]';
    if (type === 'VIDEO') return '[Video]';
    if (type === 'STICKER') return '[Figurinha]';
    if (type === 'LOCATION') return '[Localizacao]';
    if (type === 'CONTACT') return 'Contato compartilhado';
    if (type === 'CONTACTS') {
      const count = input.contactCount ?? 0;
      return count > 0 ? `${count} contatos compartilhados` : 'Contatos compartilhados';
    }
    if (type === 'BUTTON') return '[Resposta interativa]';
    return '[Mensagem]';
  }

  private whatsAppQuotePreview(
    message: Pick<
      WhatsAppMessage,
      'type' | 'text' | 'mediaFileName' | 'deletedAt' | 'deletedForEveryone'
    >,
  ) {
    if (message.deletedAt || message.deletedForEveryone) {
      return 'Mensagem apagada';
    }

    const text = message.text?.trim();

    if (text) {
      return text.slice(0, quotedTextLimit);
    }

    if (message.type === 'IMAGE') return 'Imagem';
    if (message.type === 'AUDIO') return 'Áudio';
    if (message.type === 'DOCUMENT') return message.mediaFileName?.trim() || 'Documento';
    if (message.type === 'VIDEO') return 'Vídeo';
    if (message.type === 'STICKER') return 'Figurinha';
    if (message.type === 'LOCATION') return 'Localização';
    if (message.type === 'CONTACT') return 'Contato compartilhado';
    if (message.type === 'CONTACTS') return 'Contatos compartilhados';

    return 'Mensagem';
  }

  private quotedTextSnapshot(value: string | null | undefined) {
    const text = value?.trim();

    return text ? text.slice(0, quotedTextLimit) : null;
  }

  private privateConversationParticipantJid(
    input: Pick<WhatsAppConversation, 'phoneNormalized'> | string,
  ) {
    const phone = typeof input === 'string' ? input : input.phoneNormalized;
    return `${phone}@s.whatsapp.net`;
  }

  private conversationMediaFields(mediaMetadata: Record<string, unknown> | null) {
    return {
      mediaMimeType: this.optionalMetadataString(mediaMetadata, 'mimetype'),
      mediaFileName: this.optionalMetadataString(mediaMetadata, 'fileName'),
      mediaSizeBytes: this.optionalMetadataInt(mediaMetadata, 'size'),
      mediaDurationSeconds: this.optionalMetadataInt(mediaMetadata, 'seconds'),
    };
  }

  private buildConversationRawMetadata(normalized: NormalizedWhatsAppMessage) {
    const media = normalized.mediaMetadata;
    const metadata: Record<string, Prisma.InputJsonValue> = {
      originalType: normalized.messageType,
      isFromMe: normalized.direction === 'OUTGOING',
      isGroup: normalized.isGroup,
      source: normalized.direction === 'OUTGOING' ? 'external_outgoing' : 'webhook',
    };

    for (const [key, value] of [
      ['providerMessageId', normalized.messageId],
      ['providerUserId', normalized.providerUserId],
      ['instanceName', normalized.instanceName],
    ] as const) {
      if (value) {
        metadata[key] = value;
      }
    }

    for (const key of ['mimetype', 'size', 'seconds', 'fileName', 'caption'] as const) {
      const value = media?.[key];

      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        metadata[key] = value;
      }
    }

    if (normalized.mediaDownloadMetadata) {
      metadata.mediaDownload = normalized.mediaDownloadMetadata;
    }

    if (normalized.providerJids?.lids.length) {
      metadata.providerJids = {
        lids: normalized.providerJids.lids,
      };
    }

    if (normalized.contacts) {
      metadata.contacts = normalized.contacts;
    }

    if (normalized.replyContext) {
      metadata.replyContext = {
        providerMessageId: normalized.replyContext.providerMessageId,
        ...(normalized.replyContext.participant
          ? { participant: normalized.replyContext.participant }
          : {}),
        ...(normalized.replyContext.quotedText
          ? { quotedText: this.quotedTextSnapshot(normalized.replyContext.quotedText) }
          : {}),
      };
    }

    return metadata;
  }

  private presentConversationContacts(value: unknown) {
    if (!Array.isArray(value)) return [];

    return value.slice(0, 50).map((entry) => {
      const contact = this.asRecord(entry);
      const displayName =
        typeof contact?.displayName === 'string' && contact.displayName.trim()
          ? contact.displayName.trim().slice(0, 200)
          : null;
      const phones = Array.isArray(contact?.phones)
        ? contact.phones
            .filter((phone): phone is string => typeof phone === 'string' && Boolean(phone.trim()))
            .slice(0, 10)
            .map((phone) => phone.trim().slice(0, 80))
        : [];

      return { displayName, phones };
    });
  }

  private optionalMetadataString(metadata: Record<string, unknown> | null, key: string) {
    const value = metadata?.[key];
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private optionalMetadataInt(metadata: Record<string, unknown> | null, key: string) {
    const value = metadata?.[key];

    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
      return value;
    }

    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value);
      return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
    }

    return null;
  }

  private reconciledRawMetadataUpdate(
    current: Prisma.JsonValue | null,
    normalized: NormalizedWhatsAppMessage,
  ) {
    const next = this.buildConversationRawMetadata(normalized);

    if (current === null) {
      return { rawMetadata: next };
    }

    const currentMetadata = this.rawMetadataObject(current);
    const rawMetadata: Record<string, Prisma.JsonValue | Prisma.InputJsonValue> = {
      ...currentMetadata,
    };
    let changed = false;

    if (normalized.providerJids?.lids.length) {
      const currentProviderJids = this.asRecord(currentMetadata.providerJids);
      const currentLids = Array.isArray(currentProviderJids?.lids)
        ? currentProviderJids.lids
            .map((value) => this.normalizeProviderLid(value))
            .filter((value): value is string => Boolean(value))
        : [];
      const lids = [
        ...new Set([
          ...currentLids,
          ...normalized.providerJids.lids
            .map((value) => this.normalizeProviderLid(value))
            .filter((value): value is string => Boolean(value)),
        ]),
      ];

      if (
        lids.length &&
        (currentLids.length !== lids.length ||
          currentLids.some((lid, index) => lid !== lids[index]))
      ) {
        rawMetadata.providerJids = { ...currentProviderJids, lids };
        changed = true;
      }
    }

    if (
      normalized.mediaDownloadMetadata &&
      !Object.prototype.hasOwnProperty.call(currentMetadata, 'mediaDownload')
    ) {
      rawMetadata.mediaDownload = normalized.mediaDownloadMetadata;
      changed = true;
    }

    if (!changed) {
      return {};
    }

    return {
      rawMetadata: rawMetadata as Prisma.InputJsonValue,
    };
  }

  private mediaDownloadFromRawMetadata(
    rawMetadata: Prisma.JsonValue | null,
    type?: DownloadMediaType,
  ) {
    const metadata = this.rawMetadataObject(rawMetadata);
    const mediaDownload = this.asRecord(metadata.mediaDownload);

    if (!mediaDownload) {
      return null;
    }

    const Url = this.optionalMetadataString(mediaDownload, 'Url');
    const MediaKey = this.optionalMetadataString(mediaDownload, 'MediaKey');
    const Mimetype = this.optionalMetadataString(mediaDownload, 'Mimetype');
    const FileSHA256 = this.optionalMetadataString(mediaDownload, 'FileSHA256');
    const FileLength = this.optionalMetadataInt(mediaDownload, 'FileLength');

    if (!Url || !MediaKey || !Mimetype || !FileSHA256 || FileLength === null) {
      return null;
    }

    if (type && !this.isSafeConversationMediaMime(type, Mimetype)) {
      return null;
    }

    const DirectPath = this.optionalMetadataString(mediaDownload, 'DirectPath');
    const FileEncSHA256 = this.optionalMetadataString(mediaDownload, 'FileEncSHA256');

    return {
      Url,
      ...(DirectPath ? { DirectPath } : {}),
      MediaKey,
      Mimetype,
      ...(FileEncSHA256 ? { FileEncSHA256 } : {}),
      FileSHA256,
      FileLength,
    } satisfies ConversationMediaDownload;
  }

  private localMediaFromRawMetadata(
    rawMetadata: Prisma.JsonValue | null,
    type?: DownloadMediaType,
  ): ConversationLocalMedia | null {
    const metadata = this.rawMetadataObject(rawMetadata);
    const localMedia = this.asRecord(metadata.localMedia);

    if (!localMedia) {
      return null;
    }

    const storageKey = this.optionalMetadataString(localMedia, 'storageKey');
    const mimeType = this.optionalMetadataString(localMedia, 'mimeType');
    const sizeBytes = this.optionalMetadataInt(localMedia, 'sizeBytes');

    if (!storageKey || !mimeType || sizeBytes === null) {
      return null;
    }

    if (!this.mediaStorage.isSafeStorageKey(storageKey)) {
      return null;
    }

    if (type && !this.isSafeConversationMediaMime(type, mimeType)) {
      return null;
    }

    return { storageKey, mimeType, sizeBytes };
  }

  private rawMetadataObject(
    rawMetadata: Prisma.JsonValue | null,
  ): Record<string, Prisma.JsonValue> {
    return rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)
      ? (rawMetadata as Record<string, Prisma.JsonValue>)
      : {};
  }

  private isManualAttendanceOutbound(rawMetadata: Prisma.JsonValue | null) {
    const source = this.rawMetadataObject(rawMetadata).source;
    return (
      source === 'manual_outbound_send' ||
      source === 'manual_outbound_media_send' ||
      source === 'manual_outbound_voice_send' ||
      source === 'forward'
    );
  }

  private supportedDownloadMediaType(type: WhatsAppConversationMessageType) {
    if (
      type === 'IMAGE' ||
      type === 'DOCUMENT' ||
      type === 'AUDIO' ||
      type === 'VIDEO' ||
      type === 'STICKER'
    ) {
      return type;
    }

    return null;
  }

  private async downloadConversationMediaFromProvider(
    connection: WhatsAppConnection,
    instanceToken: string,
    input: DownloadMediaInput,
  ) {
    try {
      return await this.mapConnectionProviderError(connection, () =>
        this.provider.downloadMedia(instanceToken, input),
      );
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      throw new ServiceUnavailableException({
        code: 'MEDIA_DOWNLOAD_FAILED',
        message: 'Nao foi possivel baixar a midia do WhatsApp.',
      });
    }
  }

  private hasAvailableMedia(message: WhatsAppConversationMessageForPresenter) {
    if (message.deletedAt || message.deletedForEveryone) {
      return false;
    }

    const type = this.supportedDownloadMediaType(message.type);

    return Boolean(
      type &&
      (this.mediaDownloadFromRawMetadata(message.rawMetadata, type) ||
        this.localMediaFromRawMetadata(message.rawMetadata, type)),
    );
  }

  private parseProviderMediaDataUrl(
    dataUrl: string,
    maxBytes = WhatsAppService.conversationMediaMaxBytes,
  ) {
    const match = dataUrl.match(/^data:([^,]+);base64,([a-z0-9+/=\r\n]+)$/i);

    if (!match || !match[1] || !match[2]) {
      throw new BadRequestException({
        code: 'INVALID_MEDIA_RESPONSE',
        message: 'Provider retornou midia invalida.',
      });
    }

    const compactBase64 = match[2].replace(/\s+/g, '');
    const estimatedBytes = Math.floor((compactBase64.length * 3) / 4);

    if (estimatedBytes > maxBytes + 2) {
      throw new PayloadTooLargeException({
        code: 'MEDIA_TOO_LARGE',
        message: 'Midia excede o limite interno do CRM.',
      });
    }

    const buffer = Buffer.from(compactBase64, 'base64');
    const normalizedInput = compactBase64.replace(/=+$/, '');
    const normalizedOutput = buffer.toString('base64').replace(/=+$/, '');

    if (!buffer.length || normalizedInput !== normalizedOutput) {
      throw new BadRequestException({
        code: 'INVALID_MEDIA_RESPONSE',
        message: 'Provider retornou Base64 invalido.',
      });
    }

    return { buffer, mimetype: match[1] };
  }

  private downloadFileName(message: WhatsAppMessage, mimetype: string) {
    const existing = message.mediaFileName?.trim();

    if (existing) {
      return this.sanitizeMediaFileName(existing);
    }

    return this.sanitizeMediaFileName(
      `whatsapp-media-${message.id}.${this.fileExtension(mimetype)}`,
    );
  }

  private fileExtension(mimetype: string) {
    const map: Record<string, string> = {
      'application/pdf': 'pdf',
      'application/zip': 'zip',
      'application/x-zip-compressed': 'zip',
      'application/vnd.rar': 'rar',
      'application/x-rar-compressed': 'rar',
      'image/vnd.adobe.photoshop': 'psd',
      'application/x-photoshop': 'psd',
      'application/vnd.android.package-archive': 'apk',
      'audio/ogg': 'ogg',
      'audio/mpeg': 'mp3',
      'audio/mp4': 'm4a',
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'video/mp4': 'mp4',
    };

    const safeMimeType = this.normalizeMediaMimeType(mimetype);

    return safeMimeType ? (map[safeMimeType] ?? 'bin') : 'bin';
  }

  private assertSafeConversationMediaMime(type: DownloadMediaType, mimetype: string) {
    if (this.isSafeConversationMediaMime(type, mimetype)) {
      return;
    }

    throw new BadRequestException({
      code: 'INVALID_MEDIA_RESPONSE',
      message: 'Provider retornou midia com MIME nao permitido.',
    });
  }

  private isSafeConversationMediaMime(type: DownloadMediaType, mimetype: string) {
    const normalized = this.normalizeMediaMimeType(mimetype);

    if (type === 'IMAGE') return normalized === 'image/jpeg' || normalized === 'image/png';
    if (type === 'STICKER') return normalized === 'image/webp' || normalized === 'video/mp4';
    if (type === 'DOCUMENT') return Boolean(normalized && allowedDocumentMimeTypes.has(normalized));
    if (type === 'AUDIO') {
      return (
        normalized === 'audio/ogg' || normalized === 'audio/mpeg' || normalized === 'audio/mp4'
      );
    }
    return normalized === 'video/mp4';
  }

  private conversationMediaMaxBytesForType(type: DownloadMediaType) {
    return type === 'VIDEO'
      ? WhatsAppService.conversationVideoMaxBytes
      : WhatsAppService.conversationMediaMaxBytes;
  }

  private normalizeMediaMimeType(mimetype: string) {
    const [base] = mimetype.split(';', 1);
    const normalized = base?.trim().toLowerCase() ?? '';

    return normalized || null;
  }

  private toPrismaMessageType(type: NormalizedMessageType): WhatsAppInboundMessageType {
    const map: Record<NormalizedMessageType, WhatsAppInboundMessageType> = {
      text: 'TEXT',
      image: 'IMAGE',
      video: 'VIDEO',
      audio: 'AUDIO',
      document: 'DOCUMENT',
      sticker: 'STICKER',
      location: 'LOCATION',
      live_location: 'LIVE_LOCATION',
      contact: 'CONTACT',
      contacts: 'CONTACTS',
      reaction: 'REACTION',
      button_response: 'BUTTON_RESPONSE',
      list_response: 'LIST_RESPONSE',
      interactive_response: 'INTERACTIVE_RESPONSE',
      unknown: 'UNKNOWN',
    };

    return map[type];
  }

  private fromPrismaMessageType(type: WhatsAppInboundMessageType): NormalizedMessageType {
    const map: Record<WhatsAppInboundMessageType, NormalizedMessageType> = {
      TEXT: 'text',
      IMAGE: 'image',
      VIDEO: 'video',
      AUDIO: 'audio',
      DOCUMENT: 'document',
      STICKER: 'sticker',
      LOCATION: 'location',
      LIVE_LOCATION: 'live_location',
      CONTACT: 'contact',
      CONTACTS: 'contacts',
      REACTION: 'reaction',
      BUTTON_RESPONSE: 'button_response',
      LIST_RESPONSE: 'list_response',
      INTERACTIVE_RESPONSE: 'interactive_response',
      UNKNOWN: 'unknown',
    };

    return map[type];
  }

  private isDuplicateInboundMessage(error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      return false;
    }

    const target = Array.isArray(error.meta?.target) ? error.meta.target.join(',') : '';
    return target.includes('providerMessageId');
  }

  private isDuplicateConversationMessage(error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      return false;
    }

    const target = Array.isArray(error.meta?.target) ? error.meta.target.join(',') : '';
    return target.includes('providerMessageId') || target.includes('requestId');
  }

  private isConversationIdentityConflict(error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      return false;
    }

    const rawTarget = error.meta?.target;
    const target = Array.isArray(rawTarget)
      ? rawTarget.join(',')
      : typeof rawTarget === 'string'
        ? rawTarget
        : '';

    return (
      target.includes('phoneE164') ||
      target.includes('phoneNormalized') ||
      target.includes('whatsapp_conversations_connection_phone_e164_unique')
    );
  }

  private isPrismaUniqueConstraint(error: unknown) {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
  }

  private handleClientCreationError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = Array.isArray(error.meta?.target) ? error.meta.target.join(',') : '';

      if (target.includes('reference')) {
        throw new ConflictException('Ja existe um cliente com esta referencia.');
      }

      if (target.includes('phoneNormalized')) {
        throw new ConflictException('Ja existe um cliente cadastrado com este telefone.');
      }
    }

    throw error;
  }
}

function chunks<T>(items: T[], size: number) {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}
