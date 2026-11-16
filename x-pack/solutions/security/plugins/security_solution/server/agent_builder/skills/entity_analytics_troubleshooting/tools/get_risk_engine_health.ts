/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { z } from '@kbn/zod/v4';
import { ToolType } from '@kbn/agent-builder-common';
import type { BuiltinSkillBoundedTool } from '@kbn/agent-builder-server/skills';
import type { ElasticsearchClient } from '@kbn/core/server';
import type { EntityMaintainerStatusEntry } from '@kbn/entity-store/server';
import type {
  EntityAnalyticsRoutesDeps,
  RiskEngineConfiguration,
} from '../../../../lib/entity_analytics/types';
import { getConfiguration } from '../../../../lib/entity_analytics/risk_engine/utils/saved_object_configuration';
import { RISK_SCORE_MAINTAINER_ID } from '../../../../../common/entity_analytics/risk_score/constants';
import { LAST_RUN_SUMMARY_STATE_KEY } from '../../../../lib/entity_analytics/risk_score/maintainer/last_run_summary';
import { GET_RISK_ENGINE_HEALTH_TOOL_ID } from '../constants';
import {
  getAlertsIndex,
  getLatestEntitiesAlias,
  getRiskScoreDataStream,
  safely,
  toolError,
  toolSuccess,
} from './utils';

const DEFAULT_RANGE = { start: 'now-30d', end: 'now' };

export const getAlertFunnel = async ({
  esClient,
  spaceId,
  range,
  excludeAlertStatuses,
}: {
  esClient: ElasticsearchClient;
  spaceId: string;
  range: { start: string; end: string };
  excludeAlertStatuses: string[];
}): Promise<Record<string, number>> => {
  const index = getAlertsIndex(spaceId);
  const inRange = { range: { '@timestamp': { gte: range.start, lte: range.end } } };
  const withRiskScore = { exists: { field: 'kibana.alert.risk_score' } };
  const count = async (filter: object[], mustNot: object[] = []): Promise<number> => {
    const { count: total } = await esClient.count({
      index,
      ignore_unavailable: true,
      query: { bool: { filter, must_not: mustNot } },
    });
    return total;
  };
  const [alertsInWindow, withScore, eligible] = await Promise.all([
    count([inRange]),
    count([inRange, withRiskScore]),
    count(
      [inRange, withRiskScore],
      excludeAlertStatuses.length > 0
        ? [{ terms: { 'kibana.alert.workflow_status': excludeAlertStatuses } }]
        : []
    ),
  ]);
  return {
    alertsInWindow,
    alertsWithRiskScore: withScore,
    alertsEligibleAfterStatusExclusion: eligible,
  };
};

const getRiskIndexFreshness = async (esClient: ElasticsearchClient, spaceId: string) => {
  const response = await esClient.search({
    index: getRiskScoreDataStream(spaceId),
    size: 0,
    ignore_unavailable: true,
    aggs: {
      user: {
        filter: { exists: { field: 'user.risk' } },
        aggs: { last: { max: { field: '@timestamp' } } },
      },
      host: {
        filter: { exists: { field: 'host.risk' } },
        aggs: { last: { max: { field: '@timestamp' } } },
      },
      service: {
        filter: { exists: { field: 'service.risk' } },
        aggs: { last: { max: { field: '@timestamp' } } },
      },
    },
  });
  return response.aggregations;
};

const buildFindings = ({
  maintainer,
  config,
  isPlatinum,
  funnel,
}: {
  maintainer: EntityMaintainerStatusEntry | undefined;
  config: RiskEngineConfiguration | null;
  isPlatinum: boolean | undefined;
  funnel: Record<string, number> | undefined;
}): string[] => {
  const findings: string[] = [];
  if (!maintainer) {
    findings.push('The risk score maintainer is not installed in this space.');
  } else if (maintainer.taskStatus !== 'started') {
    findings.push(`The risk score maintainer task is "${maintainer.taskStatus}", not "started".`);
  }
  if (maintainer?.lastErrorTimestamp) {
    findings.push(`The risk score maintainer last failed at ${maintainer.lastErrorTimestamp}.`);
  }
  if (isPlatinum === false) {
    findings.push('The license is below Platinum, so risk scoring is skipped without an error.');
  }
  if (config && config.range.start === config.range.end) {
    findings.push(
      `The configured alert window is zero width (${config.range.start} to ${config.range.end}), so no alert is ever scored.`
    );
  }
  if (funnel && funnel.alertsEligibleAfterStatusExclusion === 0) {
    findings.push(
      'No alert in the configured window is eligible for scoring (missing kibana.alert.risk_score or excluded by status).'
    );
  }
  const lastRunSummary = maintainer?.customState?.[LAST_RUN_SUMMARY_STATE_KEY];
  if (lastRunSummary && typeof lastRunSummary === 'object' && !Array.isArray(lastRunSummary)) {
    const byEntityType = (lastRunSummary as Record<string, unknown>).byEntityType;
    if (byEntityType && typeof byEntityType === 'object') {
      Object.entries(byEntityType as Record<string, Record<string, number>>).forEach(
        ([entityType, summary]) => {
          if (summary.scoresDroppedNotInStore > 0) {
            findings.push(
              `In the last run, ${summary.scoresDroppedNotInStore} of ${summary.scoresCalculated} ${entityType} scores were dropped because the entity is not in the entity store.`
            );
          }
        }
      );
    }
  }
  return findings;
};

export const getRiskEngineHealthTool = (
  getStartServices: EntityAnalyticsRoutesDeps['getStartServices']
): BuiltinSkillBoundedTool => ({
  id: GET_RISK_ENGINE_HEALTH_TOOL_ID,
  type: ToolType.builtin,
  description:
    'Reports risk scoring health for the current space: the risk score maintainer task status, last success and error times, the last run summary (scores calculated, dropped because the entity is not in the store, entities created), the risk engine configuration (alert window, filters, excluded statuses), whether the license allows scoring, the alert funnel (alerts in window, with a risk score, not excluded by status), the newest risk document per entity type, and how many entities have a score. Read-only.',
  schema: z.object({}),
  handler: async (_, { savedObjectsClient, esClient, spaceId, logger }) => {
    try {
      const [, { entityStore, licensing }] = await getStartServices();
      const [maintainers, config, license] = await Promise.all([
        safely(() => entityStore.getMaintainerStatus(spaceId, [RISK_SCORE_MAINTAINER_ID])),
        getConfiguration({ savedObjectsClient, logger, namespace: spaceId }),
        safely(() => licensing.getLicense()),
      ]);
      const maintainer = maintainers.ok ? maintainers.value[0] : undefined;
      const range = config?.range ?? DEFAULT_RANGE;
      const excludeAlertStatuses = config?.excludeAlertStatuses ?? ['closed'];
      const isPlatinum = license.ok ? license.value.hasAtLeast('platinum') : undefined;

      const [funnel, riskIndexFreshness, scoredEntities] = await Promise.all([
        safely(() =>
          getAlertFunnel({
            esClient: esClient.asCurrentUser,
            spaceId,
            range,
            excludeAlertStatuses,
          })
        ),
        safely(() => getRiskIndexFreshness(esClient.asCurrentUser, spaceId)),
        safely(async () => {
          const { count } = await esClient.asCurrentUser.count({
            index: getLatestEntitiesAlias(spaceId),
            ignore_unavailable: true,
            query: { exists: { field: 'entity.risk.calculated_score_norm' } },
          });
          return count;
        }),
      ]);

      return toolSuccess({
        spaceId,
        maintainer: maintainers.ok ? maintainer ?? null : maintainers,
        configuration: config
          ? {
              enabled: config.enabled,
              range: config.range,
              filter: config.filter,
              filters: config.filters ?? [],
              excludeAlertStatuses,
              excludeAlertTags: config.excludeAlertTags ?? [],
              alertSampleSizePerShard: config.alertSampleSizePerShard,
              pageSize: config.pageSize,
            }
          : null,
        license: license.ok ? { type: license.value.type, isPlatinumOrAbove: isPlatinum } : license,
        alertFunnel: funnel,
        riskIndexFreshness,
        entitiesWithRiskScore: scoredEntities,
        findings: buildFindings({
          maintainer,
          config,
          isPlatinum,
          funnel: funnel.ok ? funnel.value : undefined,
        }),
      });
    } catch (error) {
      logger.error(`Risk engine health check failed: ${error}`);
      return toolError('Error checking risk engine health', error);
    }
  },
});
