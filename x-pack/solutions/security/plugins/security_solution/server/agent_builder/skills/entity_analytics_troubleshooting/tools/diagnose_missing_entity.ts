/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { z, lazySchema } from '@kbn/zod/v4';
import { ToolType } from '@kbn/agent-builder-common';
import type { BuiltinSkillBoundedTool } from '@kbn/agent-builder-server/skills';
import { euid, getBuiltInEntityDefinition } from '@kbn/entity-store/common/euid_helpers';
import type { EngineDescriptorSummary, LogExtractionGlobalConfig } from './utils';
import { DIAGNOSE_MISSING_ENTITY_TOOL_ID, SEARCHABLE_IDENTITY_FIELDS } from '../constants';
import type { SearchableIdentityField } from '../constants';
import {
  getEngineDescriptors,
  getLatestEntitiesAlias,
  getLogExtractionGlobalConfig,
  parseDurationMs,
  pickIdentityContext,
  readField,
  resolveIndexScope,
  safely,
  toolError,
  toolSuccess,
} from './utils';

const MAX_SAMPLES = 10;
const DEFAULT_DELAY_MS = 60_000;
const FORCE_EXTRACTION_PADDING_MS = 5 * 60_000;

const schema = lazySchema(() =>
  z.object({
    field: z
      .enum(SEARCHABLE_IDENTITY_FIELDS)
      .describe('The identity field to search by, for example user.name or host.id.'),
    value: z.string().min(1).max(1024).describe('The value to look for. Matching ignores case.'),
    lookbackDays: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(7)
      .describe('How many days of source logs to search. Defaults to 7.'),
  })
);

type EntityTypeForField = 'user' | 'host' | 'service';

const entityTypeForField = (field: SearchableIdentityField): EntityTypeForField =>
  field.split('.')[0] as EntityTypeForField;

const caseInsensitiveTerm = (field: string, value: string) => ({
  term: { [field]: { value, case_insensitive: true } },
});

const forceExtractionSnippet = (
  entityType: EntityTypeForField,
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

const describeTiming = (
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

const summarizeLogExtraction = (globalConfig: LogExtractionGlobalConfig | null) => ({
  delay: globalConfig?.delay ?? '1m',
  lookbackPeriod: globalConfig?.lookbackPeriod ?? '3h',
  maxLogsPerWindow: globalConfig?.maxLogsPerWindow ?? null,
  maxLogsPerWindowCapBehavior: globalConfig?.maxLogsPerWindowCapBehavior ?? 'drop',
});

const indexBuckets = (aggregations: unknown): Array<{ key: string; doc_count: number }> =>
  (aggregations as { by_index?: { buckets?: Array<{ key: string; doc_count: number }> } })?.by_index
    ?.buckets ?? [];

const describeSample = ({
  hit: { _index, _source },
  entityType,
  spaceId,
  engine,
  delayMs,
}: {
  hit: { _index: string; _source?: Record<string, unknown> };
  entityType: EntityTypeForField;
  spaceId: string;
  engine: EngineDescriptorSummary | undefined;
  delayMs: number;
}) => {
  if (!_source) {
    return [];
  }
  const definition = getBuiltInEntityDefinition(entityType);
  const creationEuid = euid.getEuidFromObject(definition, _source);
  const lookupEuid = euid.getEuidFromObjectForSearch(definition, _source);
  const timestamp = readField(_source, '@timestamp');
  return [
    {
      index: _index,
      identityContext: pickIdentityContext(_source),
      euidIfCreated: creationEuid ?? null,
      euidForLookup: lookupEuid ?? null,
      passesCreationGate: Boolean(creationEuid),
      ...describeTiming(_source, engine, delayMs),
      forceExtraction:
        typeof timestamp === 'string'
          ? forceExtractionSnippet(entityType, spaceId, timestamp)
          : null,
    },
  ];
};

export const diagnoseMissingEntityTool = (): BuiltinSkillBoundedTool<typeof schema> => ({
  id: DIAGNOSE_MISSING_ENTITY_TOOL_ID,
  type: ToolType.builtin,
  description:
    'Diagnoses why a user, host or service is missing from the Entity Store. Given an identity field and value, it: searches the store for entities with that value (ignoring case); checks whether source logs with that value exist inside the indices log extraction reads, and lists indices outside that scope that have it; and, for sample in-scope documents, computes the EUID, whether the document passes the entity creation gate, whether that EUID exists in the store, ingest lag versus the extraction delay, and whether extraction has reached the document yet. Returns a force extraction snippet the user can run. Read-only.',
  schema,
  handler: async (
    { field, value, lookbackDays },
    { savedObjectsClient, esClient, spaceId, logger }
  ) => {
    try {
      const client = esClient.asCurrentUser;
      const entityType = entityTypeForField(field);
      const timeFilter = { range: { '@timestamp': { gte: `now-${lookbackDays}d` } } };
      const valueQuery = caseInsensitiveTerm(field, value);

      const [engines, globalConfig] = await Promise.all([
        getEngineDescriptors(savedObjectsClient),
        getLogExtractionGlobalConfig(savedObjectsClient),
      ]);
      const engine = engines.find(({ type }) => type === entityType);
      const delayMs = parseDurationMs(globalConfig?.delay) ?? DEFAULT_DELAY_MS;
      const indexScope = await resolveIndexScope({
        savedObjectsClient,
        esClient: client,
        spaceId,
        globalConfig,
      });

      const [storeMatches, inScope, allIndices] = await Promise.all([
        client.search<Record<string, unknown>>({
          index: getLatestEntitiesAlias(spaceId),
          size: 10,
          ignore_unavailable: true,
          query: {
            bool: {
              should: [valueQuery, caseInsensitiveTerm('entity.name', value)],
              minimum_should_match: 1,
            },
          },
          _source: [
            'entity.id',
            'entity.name',
            'entity.namespace',
            'entity.source',
            'entity.lifecycle',
          ],
        }),
        safely(() =>
          client.search<Record<string, unknown>>({
            index: indexScope.searchPattern,
            size: MAX_SAMPLES,
            ignore_unavailable: true,
            allow_no_indices: true,
            timeout: '30s',
            sort: [{ '@timestamp': 'desc' }],
            query: { bool: { filter: [valueQuery, timeFilter] } },
            aggs: { by_index: { terms: { field: '_index', size: 20 } } },
          })
        ),
        safely(() =>
          client.search({
            index: '*,-.*',
            size: 0,
            ignore_unavailable: true,
            allow_no_indices: true,
            timeout: '30s',
            query: { bool: { filter: [valueQuery, timeFilter] } },
            aggs: { by_index: { terms: { field: '_index', size: 50 } } },
          })
        ),
      ]);

      const inScopeIndices = new Set(
        inScope.ok ? indexBuckets(inScope.value.aggregations).map(({ key }) => key) : []
      );
      const outOfScopeIndices = allIndices.ok
        ? indexBuckets(allIndices.value.aggregations).filter(({ key }) => !inScopeIndices.has(key))
        : [];

      const samples = inScope.ok
        ? inScope.value.hits.hits.flatMap((hit) =>
            describeSample({ hit, entityType, spaceId, engine, delayMs })
          )
        : [];

      const candidateEuids = [
        ...new Set(
          samples.flatMap(({ euidIfCreated, euidForLookup }) =>
            [euidIfCreated, euidForLookup].filter((id): id is string => Boolean(id))
          )
        ),
      ];
      const existing = candidateEuids.length
        ? await client.search<{ entity?: { id?: string } }>({
            index: getLatestEntitiesAlias(spaceId),
            size: candidateEuids.length,
            ignore_unavailable: true,
            query: { terms: { 'entity.id': candidateEuids } },
            _source: ['entity.id'],
          })
        : undefined;
      const existingEuids = new Set(
        existing?.hits.hits.map(({ _source }) => _source?.entity?.id).filter(Boolean) ?? []
      );

      return toolSuccess({
        spaceId,
        search: { field, value, lookbackDays, entityType },
        entityStoreMatches: storeMatches.hits.hits.map(({ _source }) => _source),
        engine: engine ?? null,
        logExtraction: summarizeLogExtraction(globalConfig),
        indexScope,
        sourceLogsInScope: inScope.ok
          ? {
              matchingDocsByIndex: indexBuckets(inScope.value.aggregations),
              timedOut: inScope.value.timed_out,
            }
          : inScope,
        sourceLogsOutsideScope: allIndices.ok ? outOfScopeIndices : allIndices,
        samples: samples.map((sample) => ({
          ...sample,
          euidExistsInStore:
            (sample.euidIfCreated !== null && existingEuids.has(sample.euidIfCreated)) ||
            (sample.euidForLookup !== null && existingEuids.has(sample.euidForLookup)),
        })),
      });
    } catch (error) {
      logger.error(`Missing entity diagnosis failed: ${error}`);
      return toolError('Error diagnosing missing entity', error);
    }
  },
});
