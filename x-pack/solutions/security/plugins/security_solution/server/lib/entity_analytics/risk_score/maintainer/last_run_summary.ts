/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { RunMetrics } from './instrumentation/run_metrics_tracker';

/** Key under which the risk score maintainer persists its most recent run in task state. */
export const LAST_RUN_SUMMARY_STATE_KEY = 'lastRunSummary';

export type LastRunStatus = 'success' | 'error' | 'aborted' | 'skipped';

export interface LastRunEntityTypeSummary {
  [key: string]: string | number | null;
  status: 'success' | 'error' | 'aborted';
  durationMs: number;
  scoresCalculated: number;
  scoresMissingFromStore: number;
  scoresDroppedNotInStore: number;
  entitiesCreated: number;
  entitiesCreateSkipped: number;
  entitiesCreateFailed: number;
  scoresWrittenRiskIndexBase: number;
  scoresWrittenRiskIndexResolution: number;
  scoresFailed: number;
  pagesProcessed: number;
}

export interface LastRunSummary {
  [key: string]: string | number | null | Record<string, LastRunEntityTypeSummary>;
  calculationRunId: string | null;
  startedAt: string;
  completedAt: string;
  status: LastRunStatus;
  /** Why the run did not score anything, when `status` is `skipped`. */
  skipReason: string | null;
  durationMs: number;
  byEntityType: Record<string, LastRunEntityTypeSummary>;
}

/** Converts the per-entity-type metrics into the compact, JSON-safe shape stored in task state. */
export const toLastRunEntityTypeSummary = (
  metrics: RunMetrics,
  status: LastRunEntityTypeSummary['status'],
  durationMs: number
): LastRunEntityTypeSummary => ({
  status,
  durationMs,
  scoresCalculated: metrics.scoresCalculatedBase,
  scoresMissingFromStore: metrics.scoresMissingFromStoreBase,
  scoresDroppedNotInStore: metrics.scoresDroppedNotInStore,
  entitiesCreated: metrics.entitiesCreated,
  entitiesCreateSkipped: metrics.entitiesCreateSkipped,
  entitiesCreateFailed: metrics.entitiesCreateFailed,
  scoresWrittenRiskIndexBase: metrics.scoresWrittenRiskIndexBase,
  scoresWrittenRiskIndexResolution: metrics.scoresWrittenRiskIndexResolution,
  scoresFailed:
    metrics.scoresFailedBase + metrics.scoresFailedResolution + metrics.scoresFailedResetToZero,
  pagesProcessed: metrics.pagesProcessed,
});
