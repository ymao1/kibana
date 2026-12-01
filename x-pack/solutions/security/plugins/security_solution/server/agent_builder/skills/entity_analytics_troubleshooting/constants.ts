/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

export const ENTITY_ANALYTICS_TROUBLESHOOTING_SKILL_ID = 'entity-analytics-troubleshooting';

const toolId = (name: string): string => `entity_analytics_troubleshooting.${name}`;

export const GET_ENTITY_STORE_HEALTH_TOOL_ID = toolId('get_entity_store_health');
export const GET_RISK_ENGINE_HEALTH_TOOL_ID = toolId('get_risk_engine_health');
export const EXPLAIN_ENTITY_RISK_SCORE_TOOL_ID = toolId('explain_entity_risk_score');
export const DIAGNOSE_MISSING_ENTITY_TOOL_ID = toolId('diagnose_missing_entity');
export const EXPLAIN_DOCUMENT_ENTITY_IDS_TOOL_ID = toolId('explain_document_entity_ids');

/** Identity fields a user can search by when an entity is missing from the store. */
export const SEARCHABLE_IDENTITY_FIELDS = [
  'user.name',
  'user.id',
  'user.email',
  'host.name',
  'host.id',
  'host.hostname',
  'service.name',
] as const;

export type SearchableIdentityField = (typeof SEARCHABLE_IDENTITY_FIELDS)[number];

/** Fields that decide whether and how a source document becomes an entity. */
export const IDENTITY_CONTEXT_FIELDS = [
  '@timestamp',
  'event.ingested',
  'event.kind',
  'event.category',
  'event.type',
  'event.outcome',
  'event.module',
  'data_stream.dataset',
  'user.name',
  'user.id',
  'user.email',
  'user.domain',
  'host.id',
  'host.name',
  'host.hostname',
  'service.name',
] as const;
