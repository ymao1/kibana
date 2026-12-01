/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { defineSkillType } from '@kbn/agent-builder-server/skills/type_definition';
import type { EntityAnalyticsRoutesDeps } from '../../../lib/entity_analytics/types';
import { SECURITY_GET_ENTITY_TOOL_ID, SECURITY_SEARCH_ENTITIES_TOOL_ID } from '../../tools';
import {
  DIAGNOSE_MISSING_ENTITY_TOOL_ID,
  ENTITY_ANALYTICS_TROUBLESHOOTING_SKILL_ID,
  EXPLAIN_DOCUMENT_ENTITY_IDS_TOOL_ID,
  EXPLAIN_ENTITY_RISK_SCORE_TOOL_ID,
  GET_ENTITY_STORE_HEALTH_TOOL_ID,
  GET_RISK_ENGINE_HEALTH_TOOL_ID,
} from './constants';
import {
  diagnoseMissingEntityTool,
  explainDocumentEntityIdsTool,
  explainEntityRiskScoreTool,
  getEntityStoreHealthTool,
  getRiskEngineHealthTool,
} from './tools';
import {
  DOCUMENT_ENTITY_IDS_PLAYBOOK,
  ENTITY_CREATION_RULES,
  MISSING_ENTITY_PLAYBOOK,
  MISSING_RISK_SCORE_PLAYBOOK,
  STORE_HEALTH_PLAYBOOK,
} from './playbooks';

const content = `# Entity Analytics Troubleshooting

Diagnose Entity Store and entity risk scoring problems in the current space, using evidence from the tools below.

## When to use this skill

- "Why does this entity have no risk score?", "why did the score stop updating?", "why is the score lower than expected?"
- "Why is this user or host not in the entity store?", "why is this entity missing from Entity Analytics?"
- "Is entity extraction falling behind?", "troubleshoot the entity store", entity store engine errors
- The user pastes a log or alert document and asks which entity ID it produces, or why it produces none

## Tools

- **${GET_ENTITY_STORE_HEALTH_TOOL_ID}**: engine status and errors, extraction lag, extraction tasks, log extraction config, index scope.
- **${GET_RISK_ENGINE_HEALTH_TOOL_ID}**: risk score maintainer status, last run summary, risk engine config, license, alert funnel.
- **${EXPLAIN_ENTITY_RISK_SCORE_TOOL_ID}**: for one entity.id, which alerts resolve to it and why the others do not.
- **${DIAGNOSE_MISSING_ENTITY_TOOL_ID}**: for one identity field and value, why no entity exists.
- **${EXPLAIN_DOCUMENT_ENTITY_IDS_TOOL_ID}**: for one pasted log or alert document, the entity IDs it produces per entity type, and why it produces none.
- **${SECURITY_SEARCH_ENTITIES_TOOL_ID}** and **${SECURITY_GET_ENTITY_TOOL_ID}**: find an entity.id when the user gives only a name.

## Pick a playbook

- Missing or stale risk score: follow './missing_risk_score_playbook'.
- Entity missing from the store: follow './missing_entity_playbook'.
- General Entity Store health or "falling behind": follow './store_health_playbook'.
- A pasted document ("what entity ID does this produce?", "why is no entity created from this?"): follow './document_entity_ids_playbook'.
- To reason about whether a document can create an entity and what its EUID is, read './entity_creation_rules'.

The playbooks link to each other. A missing risk score often turns out to be a missing entity, and a missing entity often turns out to be extraction falling behind. Follow the chain until you reach a cause that the evidence supports.

## Rules

- Always call the relevant tools before giving a diagnosis. Never diagnose from the user's description alone.
- Quote the evidence: entity ids, counts, timestamps, config values and the tool's \`findings\`.
- Background tasks can report success while writing nothing. Trust document counts and timestamps over task status.
- Everything is per space. Alerts, entities, config and the risk engine in one space never affect another.
- Stay in the current space. Never query alerts, entities or risk scores of other spaces, and don't use search or ES|QL tools on index patterns that span spaces (for example \`.alerts-security.alerts-*\`, \`.internal.alerts-*\` or \`entities-latest-*\`). If the evidence suggests the data lives in another space, say so and ask the user to check in that space.
- The tools are read-only. To fix something, give the user the exact Dev Tools request to run, say what it changes and what to check afterwards. Prefix Kibana API paths with \`kbn:\`, and with \`/s/<space>\` outside the default space.
- Be careful with config changes: \`excludedIndexPatterns\` and \`additionalIndexPatterns\` replace the whole list, so include the existing values. A larger \`maxLogsPerWindow\` makes each run heavier and can cause timeouts.
- If the evidence does not point to a cause, say so, and say which data would settle it (for example a Kibana log search for a specific message).
- End with a short summary: the cause, the evidence, and the next step.
`;

export const createEntityAnalyticsTroubleshootingSkill = ({
  getStartServices,
}: {
  getStartServices: EntityAnalyticsRoutesDeps['getStartServices'];
}) =>
  defineSkillType({
    id: ENTITY_ANALYTICS_TROUBLESHOOTING_SKILL_ID,
    name: ENTITY_ANALYTICS_TROUBLESHOOTING_SKILL_ID,
    basePath: 'skills/security/entities',
    description:
      'Troubleshoot Entity Analytics: why an entity has no risk score or its score stopped updating, why a user, host or service is missing from the Entity Store, whether Entity Store log extraction is failing or falling behind, and which entity ID a pasted log or alert document produces (or why it produces none). ' +
      'Use for diagnosis and remediation advice, not for investigating an entity’s risk (entity-analytics skill).',
    content,
    referencedContent: [
      {
        relativePath: '.',
        name: 'missing_risk_score_playbook',
        content: MISSING_RISK_SCORE_PLAYBOOK,
      },
      { relativePath: '.', name: 'missing_entity_playbook', content: MISSING_ENTITY_PLAYBOOK },
      { relativePath: '.', name: 'store_health_playbook', content: STORE_HEALTH_PLAYBOOK },
      {
        relativePath: '.',
        name: 'document_entity_ids_playbook',
        content: DOCUMENT_ENTITY_IDS_PLAYBOOK,
      },
      { relativePath: '.', name: 'entity_creation_rules', content: ENTITY_CREATION_RULES },
    ],
    getRegistryTools: () => [SECURITY_SEARCH_ENTITIES_TOOL_ID, SECURITY_GET_ENTITY_TOOL_ID],
    getInlineTools: () => [
      getEntityStoreHealthTool(getStartServices),
      getRiskEngineHealthTool(getStartServices),
      explainEntityRiskScoreTool(),
      diagnoseMissingEntityTool(),
      explainDocumentEntityIdsTool(),
    ],
  });
