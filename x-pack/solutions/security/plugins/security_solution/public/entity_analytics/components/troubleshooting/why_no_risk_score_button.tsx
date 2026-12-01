/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useCallback } from 'react';
import { AiButtonIcon } from '@kbn/shared-ux-ai-components';
import { useEntityTroubleshootingChat } from './use_entity_troubleshooting_chat';
import { getWhyNoRiskScorePrompt } from './prompts';
import * as i18n from './translations';

export const WHY_NO_RISK_SCORE_BUTTON_TEST_ID = 'entityFlyoutWhyNoRiskScoreButton';

export interface WhyNoRiskScoreButtonProps {
  entityType: string;
  entityName: string;
  /** The entity store id, when the entity is in the store. */
  entityId?: string;
}

/** Icon shown in the risk contributions header that asks the troubleshooting skill why there is no score. */
export const WhyNoRiskScoreButton: React.FC<WhyNoRiskScoreButtonProps> = ({
  entityType,
  entityName,
  entityId,
}) => {
  const { isAvailable, openTroubleshootingChat } = useEntityTroubleshootingChat();

  const handleClick = useCallback(() => {
    openTroubleshootingChat(getWhyNoRiskScorePrompt({ entityType, entityId, entityName }));
  }, [entityId, entityName, entityType, openTroubleshootingChat]);

  if (!isAvailable) {
    return null;
  }

  return (
    <AiButtonIcon
      variant="empty"
      size="xs"
      iconType="productAgent"
      aria-label={i18n.WHY_NO_RISK_SCORE}
      withToolTip
      toolTipContent={i18n.WHY_NO_RISK_SCORE_TOOLTIP}
      onClick={handleClick}
      data-test-subj={WHY_NO_RISK_SCORE_BUTTON_TEST_ID}
    />
  );
};
