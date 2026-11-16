/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useCallback } from 'react';
import { AiButton } from '@kbn/shared-ux-ai-components';
import { useEntityTroubleshootingChat } from './use_entity_troubleshooting_chat';
import { TROUBLESHOOT_ENTITY_STORE_PROMPT } from './prompts';
import * as i18n from './translations';

export const TROUBLESHOOT_ENTITY_STORE_BUTTON_TEST_ID = 'eaTroubleshootEntityStoreButton';

export interface TroubleshootEntityStoreButtonProps {
  /** The status response already shown on the page, attached so the agent starts from it. */
  status: unknown;
}

/** Opens a troubleshooting chat about Entity Store health from the management page. */
export const TroubleshootEntityStoreButton: React.FC<TroubleshootEntityStoreButtonProps> = ({
  status,
}) => {
  const { isAvailable, openTroubleshootingChat } = useEntityTroubleshootingChat();

  const handleClick = useCallback(() => {
    openTroubleshootingChat(TROUBLESHOOT_ENTITY_STORE_PROMPT, [
      {
        type: 'text',
        description: i18n.ENTITY_STORE_STATUS_ATTACHMENT_DESCRIPTION,
        data: { content: JSON.stringify(status, null, 2) },
      },
    ]);
  }, [openTroubleshootingChat, status]);

  if (!isAvailable) {
    return null;
  }

  return (
    <AiButton
      variant="empty"
      size="s"
      iconType="productAgent"
      onClick={handleClick}
      data-test-subj={TROUBLESHOOT_ENTITY_STORE_BUTTON_TEST_ID}
    >
      {i18n.TROUBLESHOOT_ENTITY_STORE}
    </AiButton>
  );
};
