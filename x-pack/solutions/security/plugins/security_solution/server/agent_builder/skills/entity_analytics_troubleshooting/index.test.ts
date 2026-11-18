/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { validateToolId } from '@kbn/agent-builder-common';
import type { EntityAnalyticsRoutesDeps } from '../../../lib/entity_analytics/types';
import { createEntityAnalyticsTroubleshootingSkill } from '.';
import {
  buildOtherSpacesAlertsQuery,
  classifyEuidMismatch,
} from './tools/explain_entity_risk_score';
import { parseDurationMs } from './tools/utils';

const getStartServices = jest.fn() as unknown as EntityAnalyticsRoutesDeps['getStartServices'];

describe('createEntityAnalyticsTroubleshootingSkill', () => {
  const skill = createEntityAnalyticsTroubleshootingSkill({ getStartServices });

  it('defines the skill under the entities path', () => {
    expect(skill.id).toBe('entity-analytics-troubleshooting');
    expect(skill.basePath).toBe('skills/security/entities');
    expect(skill.description.length).toBeLessThanOrEqual(1024);
  });

  it('ships one playbook per troubleshooting flow plus the creation rules', () => {
    expect(skill.referencedContent?.map(({ name }) => name)).toEqual([
      'missing_risk_score_playbook',
      'missing_entity_playbook',
      'store_health_playbook',
      'entity_creation_rules',
    ]);
  });

  it('registers four inline tools with valid ids', async () => {
    const tools = await skill.getInlineTools?.();
    expect(tools).toHaveLength(4);
    tools?.forEach(({ id }) => {
      expect(validateToolId({ toolId: id, builtIn: true })).toBeUndefined();
    });
  });
});

describe('classifyEuidMismatch', () => {
  const entityId = 'user:Jane.Doe@corp.com@active_directory';

  it.each([
    [entityId, 'matches'],
    [undefined, 'no_identity_for_entity_type'],
    ['user:jane.doe@corp.com@active_directory', 'case_mismatch'],
    ['user:Jane.Doe@corp.com@okta', 'different_namespace'],
    ['user:jdoe@HW-1@local', 'different_identity'],
  ])('classifies %s as %s', (alertEuid, expected) => {
    expect(classifyEuidMismatch(alertEuid, entityId)).toBe(expected);
  });
});

describe('buildOtherSpacesAlertsQuery', () => {
  it('excludes only the current space by space id, so spaces sharing its prefix stay included', () => {
    const identityQuery = { term: { 'user.name': 'jdoe' } };
    expect(
      buildOtherSpacesAlertsQuery({ identityQuery, rangeStart: 'now-30d', spaceId: 'prod' })
    ).toEqual({
      bool: {
        filter: [identityQuery, { range: { '@timestamp': { gte: 'now-30d' } } }],
        must_not: [{ term: { 'kibana.space_ids': 'prod' } }],
      },
    });
  });
});

describe('parseDurationMs', () => {
  it.each([
    ['90s', 90_000],
    ['1m', 60_000],
    ['3h', 10_800_000],
    ['7d', 604_800_000],
    ['soon', undefined],
    [undefined, undefined],
  ])('parses %s', (duration, expected) => {
    expect(parseDurationMs(duration)).toBe(expected);
  });
});
