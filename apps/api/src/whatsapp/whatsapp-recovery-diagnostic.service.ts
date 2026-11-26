import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  RequestTimeoutException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes } from 'node:crypto';
import type { EvaluateWhatsAppRecoveryDiagnosticDto } from './dto/evaluate-whatsapp-recovery-diagnostic.dto';
import {
  WHATSAPP_RECOVERY_CLASSIFICATION_CATEGORIES,
  type WhatsAppRecoveryClassificationCategory,
} from './whatsapp-recovery-contract';
import { WhatsAppRecoveryDiagnosticCoordinationService } from './whatsapp-recovery-diagnostic-coordination.service';
import { WhatsAppRecoveryEligibilityService } from './whatsapp-recovery-eligibility.service';

const DEFAULT_STATEMENT_TIMEOUT_MS = 5_000;
const DEFAULT_TRANSACTION_TIMEOUT_MS = 8_000;
const MIN_STATEMENT_TIMEOUT_MS = 100;
const MAX_STATEMENT_TIMEOUT_MS = 10_000;
const MIN_TRANSACTION_TIMEOUT_MS = 500;
const MAX_TRANSACTION_TIMEOUT_MS = 15_000;
const MIN_REFERENCE_KEY_LENGTH = 32;
const CASE_REFERENCE_DOMAIN = 'whatsapp-recovery-diagnostic:v1:';
const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface WhatsAppRecoveryDiagnosticItem {
  caseRef: string;
  category: WhatsAppRecoveryClassificationCategory;
  shortlistIncluded: boolean;
}

export interface WhatsAppRecoveryDiagnosticResult {
  mode: 'DIAGNOSTIC_READ_ONLY';
  comparisonMode: 'CANONICAL_ONLY';
  runRef: string;
  notAuthorization: true;
  summary: {
    total: number;
    shortlistCount: number;
    categories: Record<WhatsAppRecoveryClassificationCategory, number>;
  };
  items: WhatsAppRecoveryDiagnosticItem[];
}

@Injectable()
export class WhatsAppRecoveryDiagnosticService {
  constructor(
    @Inject(ConfigService)
    private readonly config: ConfigService,
    @Inject(WhatsAppRecoveryEligibilityService)
    private readonly eligibility: WhatsAppRecoveryEligibilityService,
    @Inject(WhatsAppRecoveryDiagnosticCoordinationService)
    private readonly coordination: WhatsAppRecoveryDiagnosticCoordinationService,
  ) {}

  async evaluate(
    dto: EvaluateWhatsAppRecoveryDiagnosticDto,
    adminId: string,
  ): Promise<WhatsAppRecoveryDiagnosticResult> {
    this.assertEnabled();
    this.assertInput(dto);
    const referenceKey = this.referenceKey();
    const statementTimeoutMs = this.timeout(
      'WHATSAPP_RECOVERY_DIAGNOSTIC_STATEMENT_TIMEOUT_MS',
      DEFAULT_STATEMENT_TIMEOUT_MS,
      MIN_STATEMENT_TIMEOUT_MS,
      MAX_STATEMENT_TIMEOUT_MS,
    );
    const transactionTimeoutMs = this.timeout(
      'WHATSAPP_RECOVERY_DIAGNOSTIC_TRANSACTION_TIMEOUT_MS',
      DEFAULT_TRANSACTION_TIMEOUT_MS,
      MIN_TRANSACTION_TIMEOUT_MS,
      MAX_TRANSACTION_TIMEOUT_MS,
    );
    if (transactionTimeoutMs <= statementTimeoutMs) {
      throw new ServiceUnavailableException({
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_CONFIGURATION_INVALID',
        message: 'Diagnostico WhatsApp indisponivel.',
      });
    }

    try {
      const result = await this.coordination.runExclusive(
        adminId,
        { statementTimeoutMs, transactionTimeoutMs },
        (tx) =>
          this.eligibility.evaluateInTransaction(tx, {
            predecessorConversationIds: dto.predecessorConversationIds,
            targetConnectionId: dto.targetConnectionId,
          }),
      );
      this.assertResultCardinality(dto.predecessorConversationIds, result.items);
      const categories = this.emptyCategoryCounts();
      const items = result.items.map((item) => {
        categories[item.classification.category] += 1;
        return {
          caseRef: this.caseRef(referenceKey, item.predecessorConversationId),
          category: item.classification.category,
          shortlistIncluded: item.classification.shortlistIncluded,
        };
      });

      return {
        mode: 'DIAGNOSTIC_READ_ONLY',
        comparisonMode: 'CANONICAL_ONLY',
        runRef: randomBytes(12).toString('hex'),
        notAuthorization: true,
        summary: {
          total: items.length,
          shortlistCount: items.filter((item) => item.shortlistIncluded).length,
          categories,
        },
        items,
      };
    } catch (error) {
      this.throwSanitized(error);
    }
  }

  private assertEnabled() {
    if (
      this.config.get<string>('WHATSAPP_RECOVERY_DIAGNOSTIC_ENABLED') !== 'true'
    ) {
      throw new NotFoundException({
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_DISABLED',
        message: 'Recurso nao encontrado.',
      });
    }
  }

  private assertInput(dto: EvaluateWhatsAppRecoveryDiagnosticDto) {
    const predecessorIds = dto.predecessorConversationIds;
    if (
      dto.comparisonMode !== 'CANONICAL_ONLY' ||
      !UUID_V4_PATTERN.test(dto.targetConnectionId) ||
      !Array.isArray(predecessorIds) ||
      predecessorIds.length < 1 ||
      predecessorIds.length > 25 ||
      predecessorIds.some((id) => !UUID_V4_PATTERN.test(id)) ||
      new Set(predecessorIds).size !== predecessorIds.length
    ) {
      throw new BadRequestException({
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_REQUEST_INVALID',
        message: 'Solicitacao de diagnostico WhatsApp invalida.',
      });
    }
  }

  private assertResultCardinality(
    expectedIds: string[],
    items: Array<{ predecessorConversationId: string }>,
  ) {
    const expected = new Set(expectedIds);
    const returned = new Set(
      items.map((item) => item.predecessorConversationId),
    );
    if (
      items.length !== expectedIds.length ||
      returned.size !== items.length ||
      returned.size !== expected.size ||
      [...returned].some((id) => !expected.has(id))
    ) {
      throw new ServiceUnavailableException({
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_CARDINALITY_INVALID',
        message: 'Diagnostico WhatsApp indisponivel.',
      });
    }
  }

  private referenceKey() {
    const key =
      this.config.get<string>('WHATSAPP_RECOVERY_DIAGNOSTIC_REFERENCE_KEY') ?? '';
    if (key.length < MIN_REFERENCE_KEY_LENGTH) {
      throw new ServiceUnavailableException({
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_CONFIGURATION_INVALID',
        message: 'Diagnostico WhatsApp indisponivel.',
      });
    }
    return key;
  }

  private timeout(
    key: string,
    defaultValue: number,
    minimum: number,
    maximum: number,
  ) {
    const configured = this.config.get<string>(key);
    if (configured === undefined || configured === '') return defaultValue;
    const value = Number(configured);
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
      throw new ServiceUnavailableException({
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_CONFIGURATION_INVALID',
        message: 'Diagnostico WhatsApp indisponivel.',
      });
    }
    return value;
  }

  private caseRef(referenceKey: string, predecessorConversationId: string) {
    return createHmac('sha256', referenceKey)
      .update(`${CASE_REFERENCE_DOMAIN}${predecessorConversationId}`)
      .digest('base64url')
      .slice(0, 24);
  }

  private emptyCategoryCounts() {
    return Object.fromEntries(
      WHATSAPP_RECOVERY_CLASSIFICATION_CATEGORIES.map((category) => [category, 0]),
    ) as Record<WhatsAppRecoveryClassificationCategory, number>;
  }

  private throwSanitized(error: unknown): never {
    if (
      error instanceof HttpException &&
      error.getStatus() === 429 &&
      this.errorCode(error) === 'WHATSAPP_RECOVERY_DIAGNOSTIC_LIMIT_REACHED'
    ) {
      throw error;
    }
    if (this.isTimeout(error)) {
      throw new RequestTimeoutException({
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_TIMEOUT',
        message: 'Diagnostico WhatsApp excedeu o tempo limite.',
      });
    }
    if (error instanceof BadRequestException) {
      throw new BadRequestException({
        code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_REQUEST_INVALID',
        message: 'Solicitacao de diagnostico WhatsApp invalida.',
      });
    }
    throw new ServiceUnavailableException({
      code: 'WHATSAPP_RECOVERY_DIAGNOSTIC_FAILED',
      message: 'Diagnostico WhatsApp indisponivel.',
    });
  }

  private errorCode(error: HttpException) {
    const response = error.getResponse();
    return typeof response === 'object' && response !== null && 'code' in response
      ? (response as { code?: unknown }).code
      : undefined;
  }

  private isTimeout(error: unknown) {
    if (!error || typeof error !== 'object') return false;
    const candidate = error as { code?: unknown; message?: unknown };
    return (
      candidate.code === 'P2028' ||
      (typeof candidate.message === 'string' &&
        /statement timeout|canceling statement|transaction.*timeout/i.test(
          candidate.message,
        ))
    );
  }
}
