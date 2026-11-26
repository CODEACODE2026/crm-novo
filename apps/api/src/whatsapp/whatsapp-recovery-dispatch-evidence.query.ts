import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES = [
  'CTE_JOIN',
  'CORRELATED_EXISTS',
  'UNION',
] as const;

export type WhatsAppRecoveryDispatchQueryStrategy =
  (typeof WHATSAPP_RECOVERY_DISPATCH_QUERY_STRATEGIES)[number];

export interface WhatsAppRecoveryDispatchEvidenceCase {
  predecessorConversationId: string;
  clientId: string | null;
  phoneNormalized: string;
}

export interface WhatsAppRecoveryDispatchEvidenceInput {
  cases: readonly WhatsAppRecoveryDispatchEvidenceCase[];
  relevantConnectionIds: readonly string[];
}

export interface WhatsAppRecoveryDispatchEvidenceResult {
  predecessorConversationId: string;
  hasActiveOrRetryableDispatch: boolean;
}

interface DispatchEvidenceRow {
  predecessorConversationId: string;
  hasActiveOrRetryableDispatch: boolean;
}

const MAX_BATCH_SIZE = 25;

export function buildWhatsAppRecoveryDispatchEvidenceSql(
  input: WhatsAppRecoveryDispatchEvidenceInput,
  strategy: WhatsAppRecoveryDispatchQueryStrategy,
): Prisma.Sql {
  validateInput(input);

  const casesSql = Prisma.join(
    input.cases.map(
      (recoveryCase) => Prisma.sql`(
        CAST(${recoveryCase.predecessorConversationId} AS UUID),
        CAST(${recoveryCase.clientId} AS UUID),
        ${recoveryCase.phoneNormalized}
      )`,
    ),
  );
  const connectionsSql = Prisma.join(
    [...new Set(input.relevantConnectionIds)].map(
      (connectionId) => Prisma.sql`(CAST(${connectionId} AS UUID))`,
    ),
  );
  const blockingPredicate = Prisma.sql`
    (
      d.status IN (
        CAST('PENDING' AS "MessageDispatchStatus"),
        CAST('SCHEDULED' AS "MessageDispatchStatus"),
        CAST('PROCESSING' AS "MessageDispatchStatus")
      )
      OR (
        d.status = CAST('FAILED' AS "MessageDispatchStatus")
        AND d.attempts < 3
        AND NULLIF(d."providerMessageId", '') IS NULL
        AND d."sentAt" IS NULL
        AND COALESCE(BTRIM(d."errorCode"), '') NOT IN (
          'PROVIDER_CONFIRMATION_MISSING',
          'PROVIDER_PERSISTENCE_UNCERTAIN',
          'PROVIDER_RESULT_UNCERTAIN'
        )
      )
    )
  `;
  const caseMatch = Prisma.sql`
    (
      (c.client_id IS NOT NULL AND d."clientId" = c.client_id)
      OR REGEXP_REPLACE(d.phone, '[^0-9]', '', 'g') = c.phone_normalized
    )
  `;

  if (strategy === 'CORRELATED_EXISTS') {
    return Prisma.sql`
      WITH
      input_cases(predecessor_id, client_id, phone_normalized) AS (
        VALUES ${casesSql}
      ),
      relevant_connections(connection_id) AS (
        VALUES ${connectionsSql}
      )
      SELECT
        c.predecessor_id AS "predecessorConversationId",
        EXISTS (
          SELECT 1
          FROM "message_dispatches" d
          JOIN relevant_connections rc
            ON rc.connection_id = d."whatsAppConnectionId"
          WHERE ${blockingPredicate}
            AND ${caseMatch}
        ) AS "hasActiveOrRetryableDispatch"
      FROM input_cases c
    `;
  }

  if (strategy === 'UNION') {
    return Prisma.sql`
      WITH
      input_cases(predecessor_id, client_id, phone_normalized) AS (
        VALUES ${casesSql}
      ),
      relevant_connections(connection_id) AS (
        VALUES ${connectionsSql}
      ),
      blocking_dispatches AS MATERIALIZED (
        SELECT
          d."clientId" AS client_id,
          REGEXP_REPLACE(d.phone, '[^0-9]', '', 'g') AS phone_normalized
        FROM "message_dispatches" d
        JOIN relevant_connections rc
          ON rc.connection_id = d."whatsAppConnectionId"
        WHERE ${blockingPredicate}
      ),
      blocked_cases AS (
        SELECT c.predecessor_id
        FROM input_cases c
        JOIN blocking_dispatches d
          ON c.client_id IS NOT NULL
         AND d.client_id = c.client_id
        UNION
        SELECT c.predecessor_id
        FROM input_cases c
        JOIN blocking_dispatches d
          ON d.phone_normalized = c.phone_normalized
      )
      SELECT
        c.predecessor_id AS "predecessorConversationId",
        (b.predecessor_id IS NOT NULL) AS "hasActiveOrRetryableDispatch"
      FROM input_cases c
      LEFT JOIN blocked_cases b USING (predecessor_id)
    `;
  }

  return Prisma.sql`
    WITH
    input_cases(predecessor_id, client_id, phone_normalized) AS (
      VALUES ${casesSql}
    ),
    relevant_connections(connection_id) AS (
      VALUES ${connectionsSql}
    ),
    blocking_dispatches AS (
      SELECT
        d."clientId" AS client_id,
        REGEXP_REPLACE(d.phone, '[^0-9]', '', 'g') AS phone_normalized
      FROM "message_dispatches" d
      JOIN relevant_connections rc
        ON rc.connection_id = d."whatsAppConnectionId"
      WHERE ${blockingPredicate}
    ),
    blocked_cases AS (
      SELECT DISTINCT c.predecessor_id
      FROM blocking_dispatches d
      JOIN input_cases c
        ON (
          (c.client_id IS NOT NULL AND d.client_id = c.client_id)
          OR d.phone_normalized = c.phone_normalized
        )
    )
    SELECT
      c.predecessor_id AS "predecessorConversationId",
      (b.predecessor_id IS NOT NULL) AS "hasActiveOrRetryableDispatch"
    FROM input_cases c
    LEFT JOIN blocked_cases b USING (predecessor_id)
  `;
}

export async function queryWhatsAppRecoveryDispatchEvidence(
  tx: Prisma.TransactionClient,
  input: WhatsAppRecoveryDispatchEvidenceInput,
  strategy: WhatsAppRecoveryDispatchQueryStrategy = 'UNION',
): Promise<WhatsAppRecoveryDispatchEvidenceResult[]> {
  const rows = await tx.$queryRaw<DispatchEvidenceRow[]>(
    buildWhatsAppRecoveryDispatchEvidenceSql(input, strategy),
  );
  return validateAndOrderRows(input.cases, rows);
}

function validateInput(input: WhatsAppRecoveryDispatchEvidenceInput) {
  if (input.cases.length === 0 || input.cases.length > MAX_BATCH_SIZE) {
    throw new BadRequestException(
      `Recovery dispatch evidence batch must contain between 1 and ${MAX_BATCH_SIZE} cases.`,
    );
  }
  if (input.relevantConnectionIds.length === 0) {
    throw new BadRequestException(
      'At least one relevant WhatsApp connection is required.',
    );
  }
  if (
    input.cases.some(
      (recoveryCase) =>
        !recoveryCase.predecessorConversationId.trim() ||
        typeof recoveryCase.phoneNormalized !== 'string',
    ) ||
    new Set(
      input.cases.map((recoveryCase) => recoveryCase.predecessorConversationId),
    ).size !== input.cases.length
  ) {
    throw new BadRequestException(
      'Recovery dispatch evidence case IDs must be non-empty and unique.',
    );
  }
  if (input.relevantConnectionIds.some((connectionId) => !connectionId.trim())) {
    throw new BadRequestException('Relevant connection IDs must be non-empty.');
  }
}

function validateAndOrderRows(
  cases: readonly WhatsAppRecoveryDispatchEvidenceCase[],
  rows: DispatchEvidenceRow[],
): WhatsAppRecoveryDispatchEvidenceResult[] {
  const expectedIds = new Set(
    cases.map((recoveryCase) => recoveryCase.predecessorConversationId),
  );
  const rowById = new Map<string, DispatchEvidenceRow>();

  for (const row of rows) {
    if (
      !expectedIds.has(row.predecessorConversationId) ||
      rowById.has(row.predecessorConversationId) ||
      typeof row.hasActiveOrRetryableDispatch !== 'boolean'
    ) {
      throw new InternalServerErrorException(
        'Recovery dispatch evidence returned an ambiguous result.',
      );
    }
    rowById.set(row.predecessorConversationId, row);
  }

  if (rowById.size !== cases.length) {
    throw new InternalServerErrorException(
      'Recovery dispatch evidence cardinality diverged from the requested batch.',
    );
  }

  return cases.map((recoveryCase) => {
    const row = rowById.get(recoveryCase.predecessorConversationId);
    if (!row) {
      throw new InternalServerErrorException(
        'Recovery dispatch evidence omitted a requested case.',
      );
    }
    return {
      predecessorConversationId: row.predecessorConversationId,
      hasActiveOrRetryableDispatch: row.hasActiveOrRetryableDispatch,
    };
  });
}
