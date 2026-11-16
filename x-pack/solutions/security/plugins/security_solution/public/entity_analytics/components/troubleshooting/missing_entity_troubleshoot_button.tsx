/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useCallback, useState } from 'react';
import type { FormEvent } from 'react';
import {
  EuiButton,
  EuiFieldText,
  EuiForm,
  EuiFormRow,
  EuiPopover,
  EuiPopoverTitle,
  EuiSelect,
  useGeneratedHtmlId,
} from '@elastic/eui';
import { AiButton } from '@kbn/shared-ux-ai-components';
import { useEntityTroubleshootingChat } from './use_entity_troubleshooting_chat';
import { getMissingEntityPrompt } from './prompts';
import * as i18n from './translations';

export const MISSING_ENTITY_BUTTON_TEST_ID = 'eaMissingEntityTroubleshootButton';
export const MISSING_ENTITY_FIELD_TEST_ID = 'eaMissingEntityTroubleshootField';
export const MISSING_ENTITY_VALUE_TEST_ID = 'eaMissingEntityTroubleshootValue';
export const MISSING_ENTITY_SUBMIT_TEST_ID = 'eaMissingEntityTroubleshootSubmit';

// Mirrors SEARCHABLE_IDENTITY_FIELDS accepted by the server-side diagnose_missing_entity tool.
const IDENTITY_FIELDS = [
  'user.name',
  'user.email',
  'user.id',
  'host.name',
  'host.id',
  'host.hostname',
  'service.name',
] as const;

const FIELD_OPTIONS = IDENTITY_FIELDS.map((field) => ({ value: field, text: field }));

/** Opens a troubleshooting chat that explains why an entity is missing from the Entity Store. */
export const MissingEntityTroubleshootButton: React.FC = () => {
  const { isAvailable, openTroubleshootingChat } = useEntityTroubleshootingChat();
  const [isOpen, setIsOpen] = useState(false);
  const [field, setField] = useState<string>(IDENTITY_FIELDS[0]);
  const [value, setValue] = useState('');
  const popoverId = useGeneratedHtmlId({ prefix: 'missingEntityTroubleshoot' });

  const togglePopover = useCallback(() => setIsOpen((open) => !open), []);
  const closePopover = useCallback(() => setIsOpen(false), []);

  const trimmedValue = value.trim();

  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      if (!trimmedValue) {
        return;
      }
      openTroubleshootingChat(getMissingEntityPrompt({ field, value: trimmedValue }));
      setIsOpen(false);
      setValue('');
    },
    [field, openTroubleshootingChat, trimmedValue]
  );

  if (!isAvailable) {
    return null;
  }

  return (
    <EuiPopover
      id={popoverId}
      aria-label={i18n.MISSING_ENTITY_POPOVER_TITLE}
      isOpen={isOpen}
      closePopover={closePopover}
      anchorPosition="downRight"
      button={
        <AiButton
          variant="empty"
          size="s"
          iconType="productAgent"
          onClick={togglePopover}
          data-test-subj={MISSING_ENTITY_BUTTON_TEST_ID}
        >
          {i18n.WHY_ENTITY_MISSING}
        </AiButton>
      }
    >
      <EuiPopoverTitle>{i18n.MISSING_ENTITY_POPOVER_TITLE}</EuiPopoverTitle>
      <EuiForm component="form" onSubmit={handleSubmit}>
        <EuiFormRow label={i18n.MISSING_ENTITY_FIELD_LABEL}>
          <EuiSelect
            options={FIELD_OPTIONS}
            value={field}
            onChange={(event) => setField(event.target.value)}
            data-test-subj={MISSING_ENTITY_FIELD_TEST_ID}
          />
        </EuiFormRow>
        <EuiFormRow
          label={i18n.MISSING_ENTITY_VALUE_LABEL}
          helpText={i18n.MISSING_ENTITY_VALUE_HELP}
        >
          <EuiFieldText
            value={value}
            onChange={(event) => setValue(event.target.value)}
            maxLength={1024}
            data-test-subj={MISSING_ENTITY_VALUE_TEST_ID}
          />
        </EuiFormRow>
        <EuiFormRow>
          <EuiButton
            type="submit"
            size="s"
            fill
            iconType="productAgent"
            isDisabled={!trimmedValue}
            data-test-subj={MISSING_ENTITY_SUBMIT_TEST_ID}
          >
            {i18n.MISSING_ENTITY_SUBMIT}
          </EuiButton>
        </EuiFormRow>
      </EuiForm>
    </EuiPopover>
  );
};
