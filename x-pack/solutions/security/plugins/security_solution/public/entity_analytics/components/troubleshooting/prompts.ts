/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

// The markdown skill link tells the agent to load the troubleshooting skill before answering.
const SKILL_LINK = '[/entity-analytics-troubleshooting](skill://entity-analytics-troubleshooting)';

export const getWhyNoRiskScorePrompt = ({
  entityType,
  entityId,
  entityName,
}: {
  entityType: string;
  entityId?: string;
  entityName: string;
}): string =>
  entityId
    ? `${SKILL_LINK} Why does the ${entityType} "${entityName}" (entity.id \`${entityId}\`) have no risk score? Follow the missing risk score playbook and tell me the cause, the evidence, and how to fix it.`
    : `${SKILL_LINK} Why does the ${entityType} "${entityName}" have no risk score? It is not in the Entity Store, so start with the missing entity playbook (search by ${entityType}.name), then tell me the cause, the evidence, and how to fix it.`;

export const getMissingEntityPrompt = ({
  field,
  value,
}: {
  field: string;
  value: string;
}): string =>
  `${SKILL_LINK} Why is the entity with \`${field}: "${value}"\` not showing up in the Entity Store? Follow the missing entity playbook and tell me the cause, the evidence, and how to fix it.`;

export const TROUBLESHOOT_ENTITY_STORE_PROMPT = `${SKILL_LINK} Troubleshoot my Entity Store. Follow the store health playbook: check engine status and errors, whether log extraction is falling behind or dropping logs, and risk scoring health. The current status from the Entity Store management page is attached. Tell me what is wrong, the evidence, and how to fix it.`;
