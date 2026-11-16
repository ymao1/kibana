/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { useCallback } from 'react';
import type { ConversationAttachment } from '@kbn/agent-builder-common/attachments';
import { useKibana } from '../../../common/lib/kibana';
import { useIsExperimentalFeatureEnabled } from '../../../common/hooks/use_experimental_features';
import { useAgentBuilderAvailability } from '../../../agent_builder/hooks/use_agent_builder_availability';

export interface EntityTroubleshootingChat {
  /** Whether the troubleshooting skill and the Agent Builder chat are both available. */
  isAvailable: boolean;
  openTroubleshootingChat: (initialMessage: string, attachments?: ConversationAttachment[]) => void;
}

/** Opens an Agent Builder chat that runs the entity analytics troubleshooting skill. */
export const useEntityTroubleshootingChat = (): EntityTroubleshootingChat => {
  const { agentBuilder } = useKibana().services;
  const { isAgentChatExperienceEnabled } = useAgentBuilderAvailability();
  const isSkillEnabled = useIsExperimentalFeatureEnabled(
    'entityAnalyticsTroubleshootingSkillEnabled'
  );

  const openTroubleshootingChat = useCallback<EntityTroubleshootingChat['openTroubleshootingChat']>(
    (initialMessage, attachments) => {
      agentBuilder?.openChat({
        newConversation: true,
        sessionTag: 'security',
        initialMessage,
        autoSendInitialMessage: true,
        attachments,
      });
    },
    [agentBuilder]
  );

  return {
    isAvailable: isSkillEnabled && isAgentChatExperienceEnabled && agentBuilder != null,
    openTroubleshootingChat,
  };
};
