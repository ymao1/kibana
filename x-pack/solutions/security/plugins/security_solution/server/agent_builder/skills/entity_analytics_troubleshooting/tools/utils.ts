/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { get } from 'lodash';
import type { ElasticsearchClient, SavedObjectsClientContract } from '@kbn/core/server';
import { SavedObjectsErrorHelpers } from '@kbn/core/server';
import type { ToolHandlerReturn } from '@kbn/agent-builder-server/tools';
import { getToolResultId } from '@kbn/agent-builder-server/tools';
import { ToolResultType } from '@kbn/agent-builder-common';
import {
  ENTITY_LATEST,
  EngineDescriptorTypeName,
  EntityStoreGlobalStateTypeName,
  getEntitiesAlias,
} from '@kbn/entity-store/server';
import { IDENTITY_CONTEXT_FIELDS } from '../constants';

export const getLatestEntitiesAlias = (spaceId: string): string =>
  getEntitiesAlias(ENTITY_LATEST, spaceId);

export const getAlertsIndex = (spaceId: string): string => `.alerts-security.alerts-${spaceId}`;

export const getRiskScoreDataStream = (spaceId: string): string =>
  `risk-score.risk-score-${spaceId}`;

export const toolSuccess = (data: Record<string, unknown>): ToolHandlerReturn => ({
  results: [{ tool_result_id: getToolResultId(), type: ToolResultType.other, data }],
});

export const toolError = (context: string, error: unknown): ToolHandlerReturn => ({
  results: [
    {
      tool_result_id: getToolResultId(),
      type: ToolResultType.error,
      data: {
        message: `${context}: ${error instanceof Error ? error.message : String(error)}`,
      },
    },
  ],
});

/** Runs a diagnostic probe and reports its failure as data instead of failing the whole tool. */
export const safely = async <T>(
  probe: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false; error: string }> => {
  try {
    return { ok: true, value: await probe() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
};

const DURATION_UNITS_MS: Readonly<Record<string, number>> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Parses entity store durations such as `90s`, `1m`, `3h` or `7d`. */
export const parseDurationMs = (duration: string | null | undefined): number | undefined => {
  const match = duration ? /^(\d+)([smhd])$/.exec(duration) : null;
  if (!match) {
    return undefined;
  }
  const [, amount, unit] = match;
  return Number(amount) * DURATION_UNITS_MS[unit];
};

export const msSince = (timestamp: string | null | undefined, now: number): number | null => {
  if (!timestamp) {
    return null;
  }
  const parsed = Date.parse(timestamp);
  return Number.isNaN(parsed) ? null : now - parsed;
};

/** Reads a field from a document that may be flattened (`a.b`) or nested (`{ a: { b } }`). */
export const readField = (doc: Record<string, unknown>, field: string): unknown =>
  doc[field] !== undefined ? doc[field] : get(doc, field);

/** Keeps only the fields that decide whether and how a document becomes an entity. */
export const pickIdentityContext = (doc: Record<string, unknown>): Record<string, unknown> =>
  IDENTITY_CONTEXT_FIELDS.reduce<Record<string, unknown>>((picked, field) => {
    const value = readField(doc, field);
    return value === undefined || value === null ? picked : { ...picked, [field]: value };
  }, {});

export interface EngineDescriptorSummary {
  type: string;
  status: string | null;
  error: unknown;
  checkpointTimestamp: string | null;
  lastExecutionTimestamp: string | null;
  logExtractionConfig: unknown;
  nonPriority: {
    status: string | null;
    error: unknown;
    checkpointTimestamp: string | null;
    lastExecutionTimestamp: string | null;
  } | null;
}

interface LogExtractionStateAttributes {
  checkpointTimestamp?: string | null;
  lastExecutionTimestamp?: string | null;
}

interface EngineDescriptorAttributes {
  type: string;
  status?: string;
  error?: unknown;
  logExtractionState?: LogExtractionStateAttributes;
  logExtractionConfig?: unknown;
  nonPriorityStatus?: string | null;
  nonPriorityError?: unknown;
  nonPriorityLogExtractionState?: LogExtractionStateAttributes | null;
}

export const getEngineDescriptors = async (
  savedObjectsClient: SavedObjectsClientContract
): Promise<EngineDescriptorSummary[]> => {
  const { saved_objects: savedObjects } = await savedObjectsClient.find<EngineDescriptorAttributes>(
    {
      type: EngineDescriptorTypeName,
      perPage: 20,
    }
  );
  return savedObjects.map(({ attributes }) => ({
    type: attributes.type,
    status: attributes.status ?? null,
    error: attributes.error ?? null,
    checkpointTimestamp: attributes.logExtractionState?.checkpointTimestamp ?? null,
    lastExecutionTimestamp: attributes.logExtractionState?.lastExecutionTimestamp ?? null,
    logExtractionConfig: attributes.logExtractionConfig ?? null,
    nonPriority:
      attributes.nonPriorityStatus || attributes.nonPriorityLogExtractionState
        ? {
            status: attributes.nonPriorityStatus ?? null,
            error: attributes.nonPriorityError ?? null,
            checkpointTimestamp:
              attributes.nonPriorityLogExtractionState?.checkpointTimestamp ?? null,
            lastExecutionTimestamp:
              attributes.nonPriorityLogExtractionState?.lastExecutionTimestamp ?? null,
          }
        : null,
  }));
};

export const DEFAULT_EXTRACTION_DELAY_MS = 60_000;
const FORCE_EXTRACTION_PADDING_MS = 5 * 60_000;

/** Compares a source document's timestamps with the extraction delay and engine checkpoint. */
export const describeTiming = (
  source: Record<string, unknown>,
  engine: EngineDescriptorSummary | undefined,
  delayMs: number
) => {
  const timestamp = readField(source, '@timestamp');
  const ingested = readField(source, 'event.ingested');
  const timestampMs = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  const ingestedMs = typeof ingested === 'string' ? Date.parse(ingested) : NaN;
  const ingestLagMs =
    Number.isNaN(timestampMs) || Number.isNaN(ingestedMs) ? null : ingestedMs - timestampMs;
  const checkpoint = engine?.checkpointTimestamp ?? engine?.lastExecutionTimestamp;
  return {
    ingestLagMs,
    // Extraction reads by @timestamp up to now - delay, so later-ingested docs are skipped.
    ingestedAfterExtractionDelay: ingestLagMs !== null && ingestLagMs > delayMs,
    notYetReachedByExtraction:
      checkpoint && !Number.isNaN(timestampMs) ? timestampMs > Date.parse(checkpoint) : null,
  };
};

/** Builds a Dev Tools request that re-runs extraction around a document's timestamp. */
export const forceExtractionSnippet = (
  entityType: string,
  spaceId: string,
  timestamp: string
): string | null => {
  const at = Date.parse(timestamp);
  if (Number.isNaN(at)) {
    return null;
  }
  const spacePrefix = spaceId === 'default' ? '' : `/s/${spaceId}`;
  return `POST kbn:${spacePrefix}/internal/security/entity_store/${entityType}/force_log_extraction?apiVersion=2
{ "fromDateISO": "${new Date(
    at - FORCE_EXTRACTION_PADDING_MS
  ).toISOString()}", "toDateISO": "${new Date(at + FORCE_EXTRACTION_PADDING_MS).toISOString()}" }`;
};

export interface LogExtractionGlobalConfig {
  additionalIndexPatterns?: string[];
  excludedIndexPatterns?: string[];
  lookbackPeriod?: string;
  delay?: string;
  frequency?: string;
  maxLogsPerPage?: number;
  maxLogsPerWindow?: number;
  maxLogsPerWindowCapBehavior?: 'defer' | 'drop';
  maxTimeWindowSize?: string;
  [key: string]: unknown;
}

/** Returns the stored (not merged) global log extraction config; unset fields use code defaults. */
export const getLogExtractionGlobalConfig = async (
  savedObjectsClient: SavedObjectsClientContract
): Promise<LogExtractionGlobalConfig | null> => {
  const { saved_objects: savedObjects } = await savedObjectsClient.find<{
    logsExtraction?: LogExtractionGlobalConfig;
  }>({ type: EntityStoreGlobalStateTypeName, perPage: 1 });
  return savedObjects[0]?.attributes.logsExtraction ?? null;
};

export const summarizeLogExtraction = (globalConfig: LogExtractionGlobalConfig | null) => ({
  delay: globalConfig?.delay ?? '1m',
  lookbackPeriod: globalConfig?.lookbackPeriod ?? '3h',
  maxLogsPerWindow: globalConfig?.maxLogsPerWindow ?? null,
  maxLogsPerWindowCapBehavior: globalConfig?.maxLogsPerWindowCapBehavior ?? 'drop',
});

export interface IndexScope {
  dataViewId: string;
  dataViewFound: boolean;
  /** Patterns from the security data view, or the `logs-*` fallback when it is missing. */
  dataViewPatterns: string[];
  additionalIndexPatterns: string[];
  excludedIndexPatterns: string[];
  /** Exact (non-wildcard) local index names in scope that do not exist; each breaks extraction. */
  missingExactIndices: string[];
  /** Comma-separated pattern string equivalent to what log extraction reads. */
  searchPattern: string;
}

const isExactLocalIndexName = (pattern: string): boolean =>
  pattern.length > 0 &&
  !pattern.includes('*') &&
  !pattern.startsWith('-') &&
  !pattern.includes(':');

/** Approximates the index patterns logs extraction reads for a space. */
export const resolveIndexScope = async ({
  savedObjectsClient,
  esClient,
  spaceId,
  globalConfig,
}: {
  savedObjectsClient: SavedObjectsClientContract;
  esClient: ElasticsearchClient;
  spaceId: string;
  globalConfig: LogExtractionGlobalConfig | null;
}): Promise<IndexScope> => {
  const dataViewId = `security-solution-${spaceId}`;
  let dataViewFound = true;
  let dataViewPatterns: string[] = ['logs-*'];
  try {
    const dataView = await savedObjectsClient.get<{ title: string }>('index-pattern', dataViewId);
    dataViewPatterns = dataView.attributes.title
      .split(',')
      .map((pattern) => pattern.trim())
      .filter(Boolean);
  } catch (error) {
    if (!SavedObjectsErrorHelpers.isNotFoundError(error)) {
      throw error;
    }
    dataViewFound = false;
  }

  const additionalIndexPatterns = globalConfig?.additionalIndexPatterns ?? [];
  const excludedIndexPatterns = globalConfig?.excludedIndexPatterns ?? [];
  const included = [...new Set([...dataViewPatterns, ...additionalIndexPatterns])].filter(
    (pattern) => !pattern.startsWith('.alerts-security')
  );

  const exactNames = included.filter(isExactLocalIndexName);
  const existence = await Promise.all(
    exactNames.map(async (index) => ({
      index,
      exists: await esClient.indices.exists({ index, allow_no_indices: false }),
    }))
  );

  return {
    dataViewId,
    dataViewFound,
    dataViewPatterns,
    additionalIndexPatterns,
    excludedIndexPatterns,
    missingExactIndices: existence.filter(({ exists }) => !exists).map(({ index }) => index),
    searchPattern: [
      ...included,
      ...excludedIndexPatterns.map((pattern) =>
        pattern.startsWith('-') ? pattern : `-${pattern}`
      ),
    ].join(','),
  };
};
