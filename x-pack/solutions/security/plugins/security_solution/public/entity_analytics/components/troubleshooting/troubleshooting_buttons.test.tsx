/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { TestProviders } from '../../../common/mock';
import { useEntityTroubleshootingChat } from './use_entity_troubleshooting_chat';
import { WhyNoRiskScoreButton, WHY_NO_RISK_SCORE_BUTTON_TEST_ID } from './why_no_risk_score_button';
import {
  MissingEntityTroubleshootButton,
  MISSING_ENTITY_BUTTON_TEST_ID,
  MISSING_ENTITY_FIELD_TEST_ID,
  MISSING_ENTITY_SUBMIT_TEST_ID,
  MISSING_ENTITY_VALUE_TEST_ID,
} from './missing_entity_troubleshoot_button';
import {
  TroubleshootEntityStoreButton,
  TROUBLESHOOT_ENTITY_STORE_BUTTON_TEST_ID,
} from './troubleshoot_entity_store_button';

jest.mock('./use_entity_troubleshooting_chat', () => ({
  useEntityTroubleshootingChat: jest.fn(),
}));

const mockUseEntityTroubleshootingChat = useEntityTroubleshootingChat as jest.Mock;
const openTroubleshootingChat = jest.fn();
const SKILL_LINK = '[/entity-analytics-troubleshooting](skill://entity-analytics-troubleshooting)';

const renderWithProviders = (ui: React.ReactElement) =>
  render(ui, { wrapper: ({ children }) => <TestProviders>{children}</TestProviders> });

describe('entity analytics troubleshooting buttons', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseEntityTroubleshootingChat.mockReturnValue({
      isAvailable: true,
      openTroubleshootingChat,
    });
  });

  describe('WhyNoRiskScoreButton', () => {
    it('renders nothing when troubleshooting is not available', () => {
      mockUseEntityTroubleshootingChat.mockReturnValue({
        isAvailable: false,
        openTroubleshootingChat,
      });
      renderWithProviders(<WhyNoRiskScoreButton entityType="host" entityName="web-01" />);

      expect(screen.queryByTestId(WHY_NO_RISK_SCORE_BUTTON_TEST_ID)).not.toBeInTheDocument();
    });

    it('is an icon button labelled with the question', () => {
      renderWithProviders(<WhyNoRiskScoreButton entityType="host" entityName="web-01" />);

      expect(screen.getByTestId(WHY_NO_RISK_SCORE_BUTTON_TEST_ID)).toHaveAccessibleName(
        'Why no risk score?'
      );
    });

    it('asks the skill about the entity id when the entity is in the store', () => {
      renderWithProviders(
        <WhyNoRiskScoreButton entityType="host" entityName="web-01" entityId="host:abc-123" />
      );
      fireEvent.click(screen.getByTestId(WHY_NO_RISK_SCORE_BUTTON_TEST_ID));

      const [prompt] = openTroubleshootingChat.mock.calls[0];
      expect(prompt).toContain(SKILL_LINK);
      expect(prompt).toContain('`host:abc-123`');
      expect(prompt).toContain('missing risk score playbook');
    });

    it('starts from the missing entity playbook when the entity is not in the store', () => {
      renderWithProviders(<WhyNoRiskScoreButton entityType="user" entityName="jdoe" />);
      fireEvent.click(screen.getByTestId(WHY_NO_RISK_SCORE_BUTTON_TEST_ID));

      const [prompt] = openTroubleshootingChat.mock.calls[0];
      expect(prompt).toContain('missing entity playbook');
      expect(prompt).toContain('user.name');
    });
  });

  describe('MissingEntityTroubleshootButton', () => {
    it('asks the skill about the chosen field and value', () => {
      renderWithProviders(<MissingEntityTroubleshootButton />);
      fireEvent.click(screen.getByTestId(MISSING_ENTITY_BUTTON_TEST_ID));
      fireEvent.change(screen.getByTestId(MISSING_ENTITY_FIELD_TEST_ID), {
        target: { value: 'host.id' },
      });

      expect(screen.getByTestId(MISSING_ENTITY_SUBMIT_TEST_ID)).toBeDisabled();

      fireEvent.change(screen.getByTestId(MISSING_ENTITY_VALUE_TEST_ID), {
        target: { value: '  HW-UUID-1  ' },
      });
      fireEvent.click(screen.getByTestId(MISSING_ENTITY_SUBMIT_TEST_ID));

      const [prompt] = openTroubleshootingChat.mock.calls[0];
      expect(prompt).toContain(SKILL_LINK);
      expect(prompt).toContain('`host.id: "HW-UUID-1"`');
    });
  });

  describe('TroubleshootEntityStoreButton', () => {
    it('attaches the entity store status to the chat', () => {
      const status = { status: 'running', engines: [{ type: 'user' }] };
      renderWithProviders(<TroubleshootEntityStoreButton status={status} />);
      fireEvent.click(screen.getByTestId(TROUBLESHOOT_ENTITY_STORE_BUTTON_TEST_ID));

      const [prompt, attachments] = openTroubleshootingChat.mock.calls[0];
      expect(prompt).toContain('store health playbook');
      expect(attachments).toEqual([
        expect.objectContaining({
          type: 'text',
          data: { content: JSON.stringify(status, null, 2) },
        }),
      ]);
    });
  });
});
