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
import { euid, getBuiltInEntityDefinition } from '@kbn/entity-store/common/euid_helpers';
import type { RiskEngineConfiguration } from '../../../../lib/entity_analytics/types';
import { getConfiguration } from '../../../../lib/entity_analytics/risk_engine/utils/saved_object_configuration';
import { EXPLAIN_ENTITY_RISK_SCORE_TOOL_ID } from '../constants';
import {
  getAlertsIndex,
  getLatestEntitiesAlias,
  pickIdentityContext,
  readField,
  safely,
  toolError,
  toolSuccess,
} from './utils';

type ScoredEntityType = 'user' | 'host' | 'service';

const SCORED_ENTITY_TYPES: readonly ScoredEntityType[] = ['user', 'host', 'service'];
const IDENTITY_LOOKUP_FIELDS = [
  'user.name',
  'user.email',
  'user.id',
  'host.id',
  'host.name',
  'service.name',
] as const;
const MAX_ALERTS = 50;

const schema = lazySchema(() =>
  z.object({
    entityId: z
      .string()
      .max(1024)
      .describe('The entity.id (EUID) of the entity, for example user:jdoe@HW-UUID-ABC@local.'),
  })
);

type MismatchReason =
  | 'matches'
  | 'no_identity_for_entity_type'
  | 'case_mismatch'
  | 'different_namespace'
  | 'different_identity';

/** Explains why an alert's EUID does not equal the entity's, given both strings. */
export const classifyEuidMismatch = (
  alertEuid: string | undefined,
  entityId: string
): MismatchReason => {
  if (!alertEuid) {
    return 'no_identity_for_entity_type';
  }
  if (alertEuid === entityId) {
    return 'matches';
  }
  if (alertEuid.toLowerCase() === entityId.toLowerCase()) {
    return 'case_mismatch';
  }
  const withoutNamespace = (id: string) => id.slice(0, id.lastIndexOf('@'));
  if (
    alertEuid.includes('@') &&
    entityId.includes('@') &&
    withoutNamespace(alertEuid).toLowerCase() === withoutNamespace(entityId).toLowerCase()
  ) {
    return 'different_namespace';
  }
  return 'different_identity';
};

const getEntityType = (entityId: string): ScoredEntityType | undefined => {
  const prefix = entityId.split(':')[0];
  return SCORED_ENTITY_TYPES.find((type) => type === prefix);
};

const findEntity = async (esClient: ElasticsearchClient, spaceId: string, entityId: string) => {
  const response = await esClient.search<Record<string, unknown>>({
    index: getLatestEntitiesAlias(spaceId),
    size: 1,
    ignore_unavailable: true,
    query: { term: { 'entity.id': entityId } },
  });
  return response.hits.hits[0]?._source;
};

const buildIdentityQuery = (entity: Record<string, unknown> | undefined, entityId: string) => {
  const values = IDENTITY_LOOKUP_FIELDS.flatMap((field) => {
    const value = entity ? readField(entity, field) : undefined;
    return typeof value === 'string' ? [{ field, value }] : [];
  });
  // Without a stored entity, fall back to the identity value embedded in the EUID.
  if (values.length === 0) {
    const firstIdentityValue = entityId.slice(entityId.indexOf(':') + 1).split('@')[0];
    values.push({ field: 'user.name', value: firstIdentityValue });
    values.push({ field: 'host.name', value: firstIdentityValue });
  }
  return {
    bool: {
      should: values.map(({ field, value }) => ({
        term: { [field]: { value, case_insensitive: true } },
      })),
      minimum_should_match: 1,
    },
  };
};

/** Matches the identity's alerts in every space except `spaceId`. */
export const buildOtherSpacesAlertsQuery = ({
  identityQuery,
  rangeStart,
  spaceId,
}: {
  identityQuery: object;
  rangeStart: string;
  spaceId: string;
}) => ({
  bool: {
    filter: [identityQuery, { range: { '@timestamp': { gte: rangeStart } } }],
    // Not an `_index` prefix: space `prod` would also exclude the alerts of space `prod-eu`.
    must_not: [{ term: { 'kibana.space_ids': spaceId } }],
  },
});

export const explainEntityRiskScoreTool = (): BuiltinSkillBoundedTool<typeof schema> => ({
  id: EXPLAIN_ENTITY_RISK_SCORE_TOOL_ID,
  type: ToolType.builtin,
  description:
    'Explains why an entity has or lacks a risk score. Fetches the entity document, then finds alerts in the risk engine window that share any identity value with it (case-insensitive) and recomputes each alert EUID the way risk scoring does. Reports alerts that match, near misses with the reason (case mismatch, different namespace, missing identity fields, different identity), alerts excluded by workflow status or missing kibana.alert.risk_score, and matching alerts in other spaces. Read-only.',
  schema,
  handler: async ({ entityId }, { savedObjectsClient, esClient, spaceId, logger }) => {
    try {
      const entityType = getEntityType(entityId);
      if (!entityType) {
        return toolError(
          'Unsupported entity',
          new Error(`Risk scoring only covers user, host and service entities, got "${entityId}"`)
        );
      }
      const definition = getBuiltInEntityDefinition(entityType);
      const config: RiskEngineConfiguration | null = await getConfiguration({
        savedObjectsClient,
        logger,
        namespace: spaceId,
      });
      const range = config?.range ?? { start: 'now-30d', end: 'now' };
      const excludeAlertStatuses = config?.excludeAlertStatuses ?? ['closed'];

      const entity = await findEntity(esClient.asCurrentUser, spaceId, entityId);
      const identityQuery = buildIdentityQuery(entity, entityId);

      const [alertsResponse, otherSpaces] = await Promise.all([
        esClient.asCurrentUser.search<Record<string, unknown>>({
          index: getAlertsIndex(spaceId),
          size: MAX_ALERTS,
          ignore_unavailable: true,
          sort: [{ '@timestamp': 'desc' }],
          query: {
            bool: {
              filter: [
                identityQuery,
                { range: { '@timestamp': { gte: range.start, lte: range.end } } },
              ],
            },
          },
        }),
        safely(async () => {
          const response = await esClient.asCurrentUser.search({
            index: '.alerts-security.alerts-*',
            size: 0,
            ignore_unavailable: true,
            query: buildOtherSpacesAlertsQuery({
              identityQuery,
              rangeStart: range.start,
              spaceId,
            }),
            aggs: { by_index: { terms: { field: '_index', size: 10 } } },
          });
          return response.aggregations;
        }),
      ]);

      const alerts = alertsResponse.hits.hits.flatMap(({ _id, _source }) => {
        if (!_source) {
          return [];
        }
        const alertEuid = euid.getEuidFromObjectForSearch(definition, _source);
        const workflowStatus = readField(_source, 'kibana.alert.workflow_status');
        const riskScore = readField(_source, 'kibana.alert.risk_score');
        return [
          {
            id: _id,
            ruleName: readField(_source, 'kibana.alert.rule.name'),
            alertEuid: alertEuid ?? null,
            euidComparison: classifyEuidMismatch(alertEuid, entityId),
            workflowStatus,
            excludedByStatus:
              typeof workflowStatus === 'string' && excludeAlertStatuses.includes(workflowStatus),
            hasRiskScore: riskScore !== undefined && riskScore !== null,
            identityContext: pickIdentityContext(_source),
          },
        ];
      });

      const countBy = (reason: MismatchReason) =>
        alerts.filter(({ euidComparison }) => euidComparison === reason).length;

      return toolSuccess({
        spaceId,
        entityId,
        entityType,
        entityInStore: Boolean(entity),
        entity: entity
          ? {
              ...pickIdentityContext(entity),
              'entity.name': readField(entity, 'entity.name'),
              'entity.namespace': readField(entity, 'entity.namespace'),
              'entity.source': readField(entity, 'entity.source'),
              'entity.confidence': readField(entity, 'entity.confidence'),
              'entity.risk': readField(entity, 'entity.risk'),
              'entity.relationships.resolution': readField(
                entity,
                'entity.relationships.resolution'
              ),
            }
          : null,
        riskEngineWindow: range,
        excludeAlertStatuses,
        alertsExamined: alerts.length,
        alertsTruncated: alerts.length === MAX_ALERTS,
        summary: {
          matching: countBy('matches'),
          matchingAndEligible: alerts.filter(
            ({ euidComparison, excludedByStatus, hasRiskScore }) =>
              euidComparison === 'matches' && !excludedByStatus && hasRiskScore
          ).length,
          caseMismatch: countBy('case_mismatch'),
          differentNamespace: countBy('different_namespace'),
          noIdentityForEntityType: countBy('no_identity_for_entity_type'),
          differentIdentity: countBy('different_identity'),
        },
        alerts,
        alertsInOtherSpaces: otherSpaces,
      });
    } catch (error) {
      logger.error(`Explaining entity risk score failed: ${error}`);
      return toolError('Error explaining entity risk score', error);
    }
  },
});
