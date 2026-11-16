/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { z } from '@kbn/zod/v4';
import { ToolType } from '@kbn/agent-builder-common';
import type { BuiltinSkillBoundedTool } from '@kbn/agent-builder-server/skills';
import type { TaskManagerStartContract } from '@kbn/task-manager-plugin/server';
import type { EntityAnalyticsRoutesDeps } from '../../../../lib/entity_analytics/types';
import { GET_ENTITY_STORE_HEALTH_TOOL_ID } from '../constants';
import type { EngineDescriptorSummary, LogExtractionGlobalConfig } from './utils';
import {
  getEngineDescriptors,
  getLatestEntitiesAlias,
  getLogExtractionGlobalConfig,
  msSince,
  parseDurationMs,
  resolveIndexScope,
  safely,
  toolError,
  toolSuccess,
} from './utils';

const EXTRACT_TASK_TYPE_PREFIX = 'entity_store:v2:extract_entity';
const DEFAULT_LOOKBACK_MS = 3 * 3_600_000;
const TASK_OVERDUE_MS = 5 * 60_000;

interface ExtractionTaskSummary {
  id: string;
  taskType: string;
  status: string;
  runAt: string;
  overdueMs: number | null;
  lastRunStatus: unknown;
  runs: unknown;
  lastError: unknown;
}

const getExtractionTasks = async (
  taskManager: TaskManagerStartContract | undefined,
  spaceId: string,
  now: number
): Promise<ExtractionTaskSummary[]> => {
  if (!taskManager) {
    return [];
  }
  const { docs } = await taskManager.fetch({
    query: { prefix: { 'task.taskType': EXTRACT_TASK_TYPE_PREFIX } },
    size: 100,
  });
  return docs
    .filter(({ id }) => id.endsWith(`:${spaceId}`))
    .map(({ id, taskType, status, runAt, state }) => {
      const runAtMs = runAt.getTime();
      return {
        id,
        taskType,
        status,
        runAt: runAt.toISOString(),
        overdueMs: now - runAtMs > TASK_OVERDUE_MS ? now - runAtMs : null,
        lastRunStatus: state?.status ?? null,
        runs: state?.runs ?? null,
        lastError: state?.lastError ?? null,
      };
    });
};

const describeEngine = (
  engine: EngineDescriptorSummary,
  lookbackMs: number,
  now: number
): Record<string, unknown> => {
  const lagMs = msSince(engine.checkpointTimestamp ?? engine.lastExecutionTimestamp, now);
  const nonPriorityLagMs = engine.nonPriority
    ? msSince(
        engine.nonPriority.checkpointTimestamp ?? engine.nonPriority.lastExecutionTimestamp,
        now
      )
    : null;
  return {
    ...engine,
    extractionLagMs: lagMs,
    nonPriorityExtractionLagMs: nonPriorityLagMs,
    // Past 1.5x the lookback period, extraction skips the backlog and restarts from recent data.
    backlogWillBeSkipped:
      (lagMs !== null && lagMs > lookbackMs * 1.5) ||
      (nonPriorityLagMs !== null && nonPriorityLagMs > lookbackMs * 1.5),
  };
};

const buildFindings = ({
  engines,
  tasks,
  globalConfig,
  missingExactIndices,
  dataViewFound,
  lookbackMs,
  now,
}: {
  engines: EngineDescriptorSummary[];
  tasks: ExtractionTaskSummary[];
  globalConfig: LogExtractionGlobalConfig | null;
  missingExactIndices: string[];
  dataViewFound: boolean;
  lookbackMs: number;
  now: number;
}): string[] => {
  const findings: string[] = [];
  if (engines.length === 0) {
    findings.push('No entity store engines are installed in this space.');
  }
  engines.forEach((engine) => {
    if (engine.status !== 'started') {
      findings.push(`Engine "${engine.type}" is "${engine.status}", not "started".`);
    }
    if (engine.error) {
      findings.push(`Engine "${engine.type}" has a stored error: ${JSON.stringify(engine.error)}.`);
    }
    if (!engine.lastExecutionTimestamp) {
      findings.push(`Engine "${engine.type}" has never completed a log extraction run.`);
    }
    const lagMs = msSince(engine.checkpointTimestamp ?? engine.lastExecutionTimestamp, now);
    if (lagMs !== null && lagMs > lookbackMs) {
      findings.push(
        `Engine "${engine.type}" extraction is ${Math.round(
          lagMs / 60_000
        )} minutes behind, which is more than the lookback period.`
      );
    }
    if (engine.nonPriority?.error) {
      findings.push(
        `Engine "${engine.type}" non-priority process has an error: ${JSON.stringify(
          engine.nonPriority.error
        )}.`
      );
    }
  });
  tasks
    .filter(({ overdueMs }) => overdueMs !== null)
    .forEach(({ id, overdueMs }) =>
      findings.push(
        `Task "${id}" is overdue by ${Math.round(
          (overdueMs ?? 0) / 60_000
        )} minutes; Task Manager may be saturated.`
      )
    );
  if (missingExactIndices.length > 0) {
    findings.push(
      `These exact index names are in scope but do not exist, which makes every extraction query fail: ${missingExactIndices.join(
        ', '
      )}.`
    );
  }
  if (!dataViewFound) {
    findings.push('The security solution data view is missing; extraction falls back to logs-*.');
  }
  if ((globalConfig?.maxLogsPerWindowCapBehavior ?? 'drop') === 'drop') {
    findings.push(
      'maxLogsPerWindowCapBehavior is "drop" (the default): logs above maxLogsPerWindow in a window are never extracted.'
    );
  }
  return findings;
};

export const getEntityStoreHealthTool = (
  getStartServices: EntityAnalyticsRoutesDeps['getStartServices']
): BuiltinSkillBoundedTool => ({
  id: GET_ENTITY_STORE_HEALTH_TOOL_ID,
  type: ToolType.builtin,
  description:
    'Reports Entity Store health for the current space: engine status and stored errors, how far log extraction is behind (checkpoint lag), whether the backlog will be skipped, extraction task state and overdue tasks, the stored log extraction config (caps, delay, cap behavior, additional and excluded index patterns), which index patterns extraction reads, exact index names that do not exist, and the number of entities in the store. Read-only.',
  schema: z.object({}),
  handler: async (_, { savedObjectsClient, esClient, spaceId, logger }) => {
    try {
      const now = Date.now();
      const [, { taskManager }] = await getStartServices();
      const [engines, globalConfig] = await Promise.all([
        getEngineDescriptors(savedObjectsClient),
        getLogExtractionGlobalConfig(savedObjectsClient),
      ]);
      const lookbackMs = parseDurationMs(globalConfig?.lookbackPeriod) ?? DEFAULT_LOOKBACK_MS;

      const [indexScope, tasks, entityCounts] = await Promise.all([
        safely(() =>
          resolveIndexScope({
            savedObjectsClient,
            esClient: esClient.asCurrentUser,
            spaceId,
            globalConfig,
          })
        ),
        safely(() => getExtractionTasks(taskManager, spaceId, now)),
        safely(async () => {
          const response = await esClient.asCurrentUser.search({
            index: getLatestEntitiesAlias(spaceId),
            size: 0,
            ignore_unavailable: true,
            aggs: { by_type: { terms: { field: 'entity.EngineMetadata.Type', size: 10 } } },
          });
          return response.aggregations;
        }),
      ]);

      return toolSuccess({
        spaceId,
        now: new Date(now).toISOString(),
        engines: engines.map((engine) => describeEngine(engine, lookbackMs, now)),
        logExtractionConfig: {
          stored: globalConfig,
          note: 'Fields that are not set use the built-in defaults: lookbackPeriod 3h, delay 1m, frequency 1m, timeout 59s, maxTimeWindowSize 15m, maxLogsPerWindowCapBehavior drop.',
        },
        indexScope,
        extractionTasks: tasks,
        entityCountsByType: entityCounts,
        findings: buildFindings({
          engines,
          tasks: tasks.ok ? tasks.value : [],
          globalConfig,
          missingExactIndices: indexScope.ok ? indexScope.value.missingExactIndices : [],
          dataViewFound: indexScope.ok ? indexScope.value.dataViewFound : true,
          lookbackMs,
          now,
        }),
      });
    } catch (error) {
      logger.error(`Entity store health check failed: ${error}`);
      return toolError('Error checking entity store health', error);
    }
  },
});
