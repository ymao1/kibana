/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useCallback } from 'react';
import { EuiFlexGroup, EuiFlexItem, EuiHorizontalRule, EuiText, EuiTitle } from '@elastic/eui';
import { AiButton } from '@kbn/shared-ux-ai-components';
import { useEntityTroubleshootingChat } from './use_entity_troubleshooting_chat';
import { getWhyNoRiskScorePrompt } from './prompts';
import * as i18n from './translations';

export const NO_RISK_SCORE_SECTION_TEST_ID = 'entityFlyoutNoRiskScoreSection';
export const WHY_NO_RISK_SCORE_BUTTON_TEST_ID = 'entityFlyoutWhyNoRiskScoreButton';

export interface NoRiskScoreSectionProps {
  entityType: string;
  entityName: string;
  /** The entity store id, when the entity is in the store. */
  entityId?: string;
}

/**
 * Shown in the entity flyout in place of the risk summary when the entity has no risk score,
 * with a button that asks the troubleshooting skill why.
 */
export const NoRiskScoreSection: React.FC<NoRiskScoreSectionProps> = ({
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
    <>
      <EuiFlexGroup
        alignItems="center"
        justifyContent="spaceBetween"
        gutterSize="s"
        responsive={false}
        data-test-subj={NO_RISK_SCORE_SECTION_TEST_ID}
      >
        <EuiFlexItem grow={false}>
          <EuiTitle size="xs">
            <h3>{i18n.RISK_SCORE_TITLE}</h3>
          </EuiTitle>
          <EuiText size="s" color="subdued">
            {i18n.NO_RISK_SCORE}
          </EuiText>
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <AiButton
            variant="empty"
            size="s"
            iconType="productAgent"
            onClick={handleClick}
            data-test-subj={WHY_NO_RISK_SCORE_BUTTON_TEST_ID}
          >
            {i18n.WHY_NO_RISK_SCORE}
          </AiButton>
        </EuiFlexItem>
      </EuiFlexGroup>
      <EuiHorizontalRule />
    </>
  );
};
