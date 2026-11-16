/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { i18n } from '@kbn/i18n';

export const RISK_SCORE_TITLE = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.noRiskScore.title',
  { defaultMessage: 'Risk score' }
);

export const NO_RISK_SCORE = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.noRiskScore.description',
  { defaultMessage: 'This entity has no risk score.' }
);

export const WHY_NO_RISK_SCORE = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.noRiskScore.buttonLabel',
  { defaultMessage: 'Why no risk score?' }
);

export const WHY_ENTITY_MISSING = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.missingEntity.buttonLabel',
  { defaultMessage: 'Why is my entity missing?' }
);

export const MISSING_ENTITY_POPOVER_TITLE = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.missingEntity.popoverTitle',
  { defaultMessage: 'Find out why an entity is missing' }
);

export const MISSING_ENTITY_FIELD_LABEL = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.missingEntity.fieldLabel',
  { defaultMessage: 'Field' }
);

export const MISSING_ENTITY_VALUE_LABEL = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.missingEntity.valueLabel',
  { defaultMessage: 'Value' }
);

export const MISSING_ENTITY_VALUE_HELP = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.missingEntity.valueHelp',
  { defaultMessage: 'The value as it appears in your logs. Matching ignores case.' }
);

export const MISSING_ENTITY_SUBMIT = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.missingEntity.submit',
  { defaultMessage: 'Troubleshoot with AI' }
);

export const TROUBLESHOOT_ENTITY_STORE = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.entityStore.buttonLabel',
  { defaultMessage: 'Troubleshoot entity store' }
);

export const ENTITY_STORE_STATUS_ATTACHMENT_DESCRIPTION = i18n.translate(
  'xpack.securitySolution.entityAnalytics.troubleshooting.entityStore.attachmentDescription',
  { defaultMessage: 'Entity Store status' }
);
