/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { z, lazySchema } from '@kbn/zod/v4';
import { ToolType } from '@kbn/agent-builder-common';
import type { BuiltinSkillBoundedTool } from '@kbn/agent-builder-server/skills';
import type { ElasticsearchClient } from '@kbn/core/server';
import {
  euid,
  getBuiltInEntityDefinition,
  getEntityCreationCandidate,
  LOCAL_NAMESPACE_EXCLUDED_USER_NAMES,
} from '@kbn/entity-store/common/euid_helpers';
import type { EntityCreationCandidate } from '@kbn/entity-store/common/euid_helpers';
import { EXPLAIN_DOCUMENT_ENTITY_IDS_TOOL_ID } from '../constants';
import {
  DEFAULT_EXTRACTION_DELAY_MS,
  describeTiming,
  forceExtractionSnippet,
  getEngineDescriptors,
  getLatestEntitiesAlias,
  getLogExtractionGlobalConfig,
  parseDurationMs,
  pickIdentityContext,
  readField,
  resolveIndexScope,
  safely,
  summarizeLogExtraction,
  toolError,
  toolSuccess,
} from './utils';

const MAX_DOCUMENT_LENGTH = 200_000;

const DOCUMENT_ENTITY_TYPES = ['user', 'host', 'service'] as const;
type DocumentEntityType = (typeof DOCUMENT_ENTITY_TYPES)[number];

const schema = lazySchema(() =>
  z.object({
    document: z
      .string()
      .min(2)
      .max(MAX_DOCUMENT_LENGTH)
      .describe(
        'The document the user pasted, as JSON: a log or an alert, either a whole Elasticsearch hit (with _index and _source) or only its source.'
      ),
    entityTypes: z
      .array(z.enum(DOCUMENT_ENTITY_TYPES))
      .min(1)
      .max(DOCUMENT_ENTITY_TYPES.length)
      .optional()
      .describe('Entity types to explain. Defaults to user, host and service.'),
  })
);

/** Fields whose values feed an EUID; numbers and booleans here are read as strings. */
const EUID_SOURCE_FIELDS = [
  'user.email',
  'user.id',
  'user.name',
  'user.domain',
  'user.entity.id',
  'host.id',
  'host.name',
  'host.hostname',
  'service.name',
  'event.module',
  'event.kind',
  'event.outcome',
  'data_stream.dataset',
  'cloud.provider',
] as const;

const isScalar = (value: unknown): value is number | boolean =>
  typeof value === 'number' || typeof value === 'boolean';

const firstValue = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);

const readString = (doc: Record<string, unknown>, field: string): string | undefined => {
  const value = firstValue(readField(doc, field));
  if (typeof value === 'string') {
    return value.length > 0 ? value : undefined;
  }
  return isScalar(value) ? String(value) : undefined;
};

const readStrings = (doc: Record<string, unknown>, field: string): string[] => {
  const value = readField(doc, field);
  const values = Array.isArray(value) ? value : [value];
  return values.filter((item) => typeof item === 'string' || isScalar(item)).map(String);
};

/**
 * Copies a document, writing numeric and boolean EUID source values as flattened strings.
 * Extraction runs in ES|QL, which reads `host.id: 4242` as `"4242"`; the in-memory helpers skip it.
 */
export const normalizeEuidSourceValues = (
  source: Record<string, unknown>
): { doc: Record<string, unknown>; convertedFields: string[] } =>
  EUID_SOURCE_FIELDS.reduce<{ doc: Record<string, unknown>; convertedFields: string[] }>(
    (acc, field) => {
      const value = readField(source, field);
      const values = Array.isArray(value) ? value : [value];
      if (!values.some(isScalar)) {
        return acc;
      }
      const asStrings = values.map((item) => (isScalar(item) ? String(item) : item));
      return {
        doc: { ...acc.doc, [field]: Array.isArray(value) ? asStrings : asStrings[0] },
        convertedFields: [...acc.convertedFields, field],
      };
    },
    { doc: { ...source }, convertedFields: [] }
  );

export interface ParsedDocument {
  source: Record<string, unknown>;
  index: string | null;
  id: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Parses a pasted hit or source document; returns an error message when it is not a JSON object. */
export const parsePastedDocument = (text: string): ParsedDocument | { error: string } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { error: `The document is not valid JSON: ${(error as Error).message}` };
  }
  if (!isRecord(parsed)) {
    return { error: 'The document must be a JSON object.' };
  }
  const { _source: source, _index: index, _id: id } = parsed;
  return {
    source: isRecord(source) ? source : parsed,
    index: typeof index === 'string' ? index : null,
    id: typeof id === 'string' ? id : null,
  };
};

export interface Finding {
  code: string;
  detail: string;
}

/** EUID namespace suffix, for example `local` in `user:alice@host-1@local`. */
const namespaceOf = (userEuid: string | undefined): string | null =>
  userEuid ? userEuid.slice(userEuid.lastIndexOf('@') + 1) : null;

const explainUser = (
  doc: Record<string, unknown>,
  isAlert: boolean,
  lookupEuid: string | undefined
): Finding[] => {
  const findings: Finding[] = [];
  const userName = readString(doc, 'user.name');
  const hostId = readString(doc, 'host.id');
  const hasIdentity = ['user.email', 'user.id', 'user.name'].some((field) =>
    readString(doc, field)
  );

  if (readStrings(doc, 'event.outcome').includes('failure')) {
    findings.push({
      code: 'event_outcome_failure',
      detail:
        'event.outcome is "failure". Documents with a failed outcome are dropped before user identity is computed, so they never create a user or resolve to one.',
    });
  }
  if (!hasIdentity) {
    findings.push({
      code: 'no_user_identity_fields',
      detail: 'None of user.email, user.id or user.name has a value.',
    });
    return findings;
  }

  const excludedName =
    userName !== undefined &&
    (LOCAL_NAMESPACE_EXCLUDED_USER_NAMES as readonly string[]).includes(userName);
  const namespace = namespaceOf(lookupEuid);

  if (userName && !hostId) {
    findings.push({
      code: 'no_host_id',
      detail:
        'user.name has a value but host.id does not, so this cannot be a local (per-host) user. The EUID comes from the identity provider ranking instead (user.email, user.id, user.name@user.domain, user.name), scoped by namespace.',
    });
  }
  if (userName && hostId && excludedName) {
    findings.push({
      code: 'service_account_name',
      detail: `user.name "${userName}" is on the list of service and system account names that are never local users, so the host does not scope it.`,
    });
  }
  if (namespace === 'local') {
    findings.push({
      code: 'local_user',
      detail:
        'user.name and host.id both have values, so this is a local user: the EUID is user.name@host.id@local. Local users are created from any log document that passes the filters.',
    });
    return findings;
  }

  if (namespace === 'unknown') {
    findings.push({
      code: 'namespace_unknown',
      detail:
        'The namespace comes from event.module, or else the first part of data_stream.dataset (mapped for okta, azure/entra_id, o365, entityanalytics_ad and asset discovery). Neither gave a value, so the namespace is "unknown"; the same person from another source gets a different EUID.',
    });
  }
  if (!isAlert && !readStrings(doc, 'event.kind').includes('asset')) {
    findings.push({
      code: 'not_inventory_document',
      detail:
        'Non-local users are only created from identity inventory documents (event.kind includes "asset", for example from an entity analytics integration). This document does not create the user; it only updates a user that already exists with the lookup EUID.',
    });
  }
  return findings;
};

const explainHost = (doc: Record<string, unknown>): Finding[] => {
  if (readString(doc, 'host.id')) {
    return [];
  }
  if (!readString(doc, 'host.name') && !readString(doc, 'host.hostname')) {
    return [
      {
        code: 'no_host_identity_fields',
        detail: 'None of host.id, host.name or host.hostname has a value.',
      },
    ];
  }
  return [
    {
      code: 'host_id_missing',
      detail:
        'host.id has no value, so the EUID falls back to host.name (or host.hostname). Documents for the same machine that do carry host.id produce a different entity (host:<host.id>).',
    },
  ];
};

const explainService = (doc: Record<string, unknown>): Finding[] =>
  readString(doc, 'service.name')
    ? []
    : [{ code: 'no_service_name', detail: 'service.name has no value.' }];

const EXPLAINERS: Readonly<
  Record<
    DocumentEntityType,
    (doc: Record<string, unknown>, isAlert: boolean, lookupEuid: string | undefined) => Finding[]
  >
> = {
  user: explainUser,
  host: explainHost,
  service: explainService,
};

const MULTI_VALUE_FIELDS = ['user.email', 'user.id', 'user.name', 'host.id', 'host.name'] as const;

export interface DocumentEntityExplanation {
  entityType: DocumentEntityType;
  /** The EUID log extraction creates or updates from this document; null for alerts. */
  euidFromExtraction: string | null;
  /** The EUID risk scoring and enrichment resolve the document to, ignoring creation rules. */
  euidForLookup: string | null;
  identityFieldsUsed: Record<string, string> | null;
  findings: Finding[];
  /** Alerts only: whether the risk engine's create-missing-entities step could create it. */
  createFromSingleAlert: EntityCreationCandidate | null;
}

/** Explains which EUID each entity type gets from a document, and why it gets none. */
export const explainDocument = (
  source: Record<string, unknown>,
  entityTypes: readonly DocumentEntityType[] = DOCUMENT_ENTITY_TYPES
): {
  isAlert: boolean;
  convertedFields: string[];
  multiValuedFields: string[];
  entities: DocumentEntityExplanation[];
} => {
  const { doc, convertedFields } = normalizeEuidSourceValues(source);
  const isAlert =
    readField(doc, 'kibana.alert.rule.uuid') !== undefined ||
    readField(doc, 'kibana.alert.uuid') !== undefined ||
    readStrings(doc, 'event.kind').includes('signal');
  const multiValuedFields = MULTI_VALUE_FIELDS.filter((field) => {
    const value = readField(doc, field);
    return Array.isArray(value) && value.length > 1;
  });

  const entities = entityTypes.map((entityType): DocumentEntityExplanation => {
    const definition = getBuiltInEntityDefinition(entityType);
    const gatedEuid = euid.getEuidFromObject(definition, doc);
    const lookupEuid = euid.getEuidFromObjectForSearch(definition, doc);
    const findings = EXPLAINERS[entityType](doc, isAlert, lookupEuid);
    if (isAlert) {
      findings.push({
        code: 'alert_document',
        detail:
          'This is an alert. Log extraction never reads alerts, so it creates no entity. Risk scoring resolves the alert to the lookup EUID and scores that entity only if it already exists in the store, unless creating missing entities is enabled (see createFromSingleAlert).',
      });
    }
    return {
      entityType,
      euidFromExtraction: isAlert ? null : gatedEuid ?? null,
      euidForLookup: lookupEuid ?? null,
      identityFieldsUsed: gatedEuid
        ? euid.getEntityIdentifiersFromDocument(definition, doc) ?? null
        : null,
      findings,
      createFromSingleAlert: isAlert ? getEntityCreationCandidate(entityType, doc) : null,
    };
  });

  return { isAlert, convertedFields, multiValuedFields, entities };
};

interface ResolvedIndices {
  indices?: Array<{ name: string }>;
  aliases?: Array<{ name: string }>;
  data_streams?: Array<{ name: string; backing_indices?: string[] }>;
}

const indexInPattern = async (
  client: ElasticsearchClient,
  pattern: string,
  index: string
): Promise<boolean> => {
  const resolved = (await client.indices.resolveIndex({
    name: pattern.split(','),
    expand_wildcards: ['open', 'hidden'],
  })) as ResolvedIndices;
  return (
    (resolved.indices ?? []).some(({ name }) => name === index) ||
    (resolved.aliases ?? []).some(({ name }) => name === index) ||
    (resolved.data_streams ?? []).some(
      ({ name, backing_indices: backing }) => name === index || (backing ?? []).includes(index)
    )
  );
};

export const explainDocumentEntityIdsTool = (): BuiltinSkillBoundedTool<typeof schema> => ({
  id: EXPLAIN_DOCUMENT_ENTITY_IDS_TOOL_ID,
  type: ToolType.builtin,
  description:
    'Explains which entity IDs (EUIDs) a pasted log or alert document produces for users, hosts and services, using the Entity Store definitions. For each type it returns the EUID log extraction would create or update, the EUID risk scoring and enrichment resolve the document to, the identity fields used, and coded findings for why no EUID is produced or no entity is created (failed outcome, missing fields, non-local user without event.kind asset, unknown namespace, host without host.id, alerts never extracted). For alerts it reports whether creating missing entities could create it. In the current space it also checks whether each EUID exists in the store, whether the document index is read by extraction, and ingest timing. Read-only.',
  schema,
  handler: async ({ document, entityTypes }, { savedObjectsClient, esClient, spaceId, logger }) => {
    const parsed = parsePastedDocument(document);
    if ('error' in parsed) {
      return toolError('Cannot explain document', parsed.error);
    }
    try {
      const client = esClient.asCurrentUser;
      const { source, index, id } = parsed;
      const explanation = explainDocument(source, entityTypes);

      const euids = [
        ...new Set(
          explanation.entities.flatMap(({ euidFromExtraction, euidForLookup }) =>
            [euidFromExtraction, euidForLookup].filter((value): value is string => Boolean(value))
          )
        ),
      ];

      const [engines, globalConfig, existing] = await Promise.all([
        getEngineDescriptors(savedObjectsClient),
        getLogExtractionGlobalConfig(savedObjectsClient),
        euids.length
          ? safely(() =>
              client.search<{ entity?: { id?: string } }>({
                index: getLatestEntitiesAlias(spaceId),
                size: euids.length,
                ignore_unavailable: true,
                query: { terms: { 'entity.id': euids } },
                _source: ['entity.id'],
              })
            )
          : Promise.resolve(null),
      ]);
      const existingEuids = new Set(
        existing?.ok
          ? existing.value.hits.hits.map(({ _source }) => _source?.entity?.id).filter(Boolean)
          : []
      );

      const delayMs = parseDurationMs(globalConfig?.delay) ?? DEFAULT_EXTRACTION_DELAY_MS;
      const indexScope =
        index && !explanation.isAlert
          ? await resolveIndexScope({ savedObjectsClient, esClient: client, spaceId, globalConfig })
          : null;
      const inScope =
        indexScope && index
          ? await safely(() => indexInPattern(client, indexScope.searchPattern, index))
          : null;
      const timestamp = readField(source, '@timestamp');

      return toolSuccess({
        spaceId,
        document: { index, id, isAlert: explanation.isAlert },
        identityContext: pickIdentityContext(source),
        convertedToStrings: explanation.convertedFields,
        multiValuedFieldsFirstValueUsed: explanation.multiValuedFields,
        entities: explanation.entities.map((entity) => {
          const engine = engines.find(({ type }) => type === entity.entityType);
          return {
            ...entity,
            existsInStore: {
              euidFromExtraction:
                entity.euidFromExtraction !== null && existingEuids.has(entity.euidFromExtraction),
              euidForLookup:
                entity.euidForLookup !== null && existingEuids.has(entity.euidForLookup),
            },
            engineStatus: engine?.status ?? null,
            timing:
              explanation.isAlert || !entity.euidFromExtraction
                ? null
                : {
                    ...describeTiming(source, engine, delayMs),
                    forceExtraction:
                      typeof timestamp === 'string'
                        ? forceExtractionSnippet(entity.entityType, spaceId, timestamp)
                        : null,
                  },
          };
        }),
        storeLookup: existing && !existing.ok ? existing : null,
        logExtraction: summarizeLogExtraction(globalConfig),
        indexReadByExtraction: inScope ? (inScope.ok ? inScope.value : inScope) : null,
        indexScope,
      });
    } catch (error) {
      logger.error(`Document entity ID explanation failed: ${error}`);
      return toolError('Error explaining document entity IDs', error);
    }
  },
});
