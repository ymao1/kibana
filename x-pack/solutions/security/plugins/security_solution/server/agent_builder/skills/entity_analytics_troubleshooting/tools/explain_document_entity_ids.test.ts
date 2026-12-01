/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { explainDocument, parsePastedDocument } from './explain_document_entity_ids';

const findingCodes = (source: Record<string, unknown>, entityType: 'user' | 'host' | 'service') =>
  explainDocument(source, [entityType]).entities[0].findings.map(({ code }) => code);

describe('parsePastedDocument', () => {
  it('unwraps a search hit', () => {
    expect(
      parsePastedDocument(
        JSON.stringify({ _index: 'logs-a', _id: '1', _source: { user: { name: 'a' } } })
      )
    ).toEqual({ source: { user: { name: 'a' } }, index: 'logs-a', id: '1' });
  });

  it('accepts a bare source document', () => {
    expect(parsePastedDocument('{"host.name":"h"}')).toEqual({
      source: { 'host.name': 'h' },
      index: null,
      id: null,
    });
  });

  it.each(['not json', '[1,2]'])('rejects %s', (text) => {
    expect(parsePastedDocument(text)).toHaveProperty('error');
  });
});

describe('explainDocument', () => {
  it('derives a local user from user.name and host.id', () => {
    const { entities } = explainDocument(
      { user: { name: 'alice' }, host: { id: 'h-1', name: 'laptop' }, event: { kind: 'event' } },
      ['user']
    );
    expect(entities[0]).toMatchObject({
      euidFromExtraction: 'user:alice@h-1@local',
      euidForLookup: 'user:alice@h-1@local',
    });
    expect(entities[0].findings.map(({ code }) => code)).toEqual(['local_user']);
  });

  it('explains identity provider activity logs that only update existing users', () => {
    const { entities } = explainDocument(
      { user: { email: 'jane@corp.com' }, event: { kind: 'event', module: 'okta' } },
      ['user']
    );
    expect(entities[0]).toMatchObject({
      euidFromExtraction: null,
      euidForLookup: 'user:jane@corp.com@okta',
    });
    expect(entities[0].findings.map(({ code }) => code)).toContain('not_inventory_document');
  });

  it('creates identity provider users from asset documents', () => {
    const { entities } = explainDocument(
      { user: { email: 'jane@corp.com' }, event: { kind: 'asset', module: 'okta' } },
      ['user']
    );
    expect(entities[0].euidFromExtraction).toBe('user:jane@corp.com@okta');
    expect(entities[0].findings).toEqual([]);
  });

  it('reports a failed outcome', () => {
    const source = { user: { name: 'bob' }, host: { id: 'h-1' }, event: { outcome: 'failure' } };
    expect(explainDocument(source, ['user']).entities[0]).toMatchObject({
      euidFromExtraction: null,
      euidForLookup: null,
    });
    expect(findingCodes(source, 'user')).toContain('event_outcome_failure');
  });

  it('reports missing host.id, service account names and unknown namespaces', () => {
    expect(findingCodes({ user: { name: 'bob' } }, 'user')).toEqual(
      expect.arrayContaining(['no_host_id', 'namespace_unknown', 'not_inventory_document'])
    );
    expect(findingCodes({ user: { name: 'root' }, host: { id: 'h-1' } }, 'user')).toContain(
      'service_account_name'
    );
  });

  it('reports documents without identity fields', () => {
    expect(findingCodes({ message: 'hello' }, 'user')).toEqual(['no_user_identity_fields']);
    expect(findingCodes({ message: 'hello' }, 'host')).toEqual(['no_host_identity_fields']);
    expect(findingCodes({ message: 'hello' }, 'service')).toEqual(['no_service_name']);
  });

  it('falls back to host.name and says so', () => {
    const { entities } = explainDocument({ host: { name: 'web-1' } }, ['host']);
    expect(entities[0].euidFromExtraction).toBe('host:web-1');
    expect(entities[0].findings.map(({ code }) => code)).toEqual(['host_id_missing']);
  });

  it('reads numeric identity values as strings', () => {
    const { entities, convertedFields } = explainDocument({ host: { id: 4242 } }, ['host']);
    expect(convertedFields).toEqual(['host.id']);
    expect(entities[0].euidFromExtraction).toBe('host:4242');
  });

  it('flags multi-valued identity fields', () => {
    expect(explainDocument({ host: { name: ['a', 'b'] } }, ['host']).multiValuedFields).toEqual([
      'host.name',
    ]);
  });

  it('treats trimmed alerts with event.kind signal as alerts', () => {
    const { isAlert, entities } = explainDocument(
      {
        'user.name': 'ghost',
        'user.email': 'ghost@acme.example',
        'event.module': 'okta',
        'event.kind': 'signal',
      },
      ['user']
    );
    expect(isAlert).toBe(true);
    expect(entities[0]).toMatchObject({
      euidFromExtraction: null,
      euidForLookup: 'user:ghost@acme.example@okta',
      createFromSingleAlert: { accepted: false, reason: 'user_not_local_namespace' },
    });
  });

  it('never extracts from alerts and reports single-alert creation', () => {
    const alert = {
      kibana: { alert: { rule: { uuid: 'rule-1' } } },
      user: { email: 'jane@corp.com' },
      host: { id: 'h-1' },
      event: { module: 'okta' },
    };
    const { isAlert, entities } = explainDocument(alert, ['user', 'host']);
    const [user, host] = entities;
    expect(isAlert).toBe(true);
    expect(user).toMatchObject({
      euidFromExtraction: null,
      euidForLookup: 'user:jane@corp.com@okta',
      createFromSingleAlert: { accepted: false, reason: 'user_not_local_namespace' },
    });
    expect(user.findings.map(({ code }) => code)).toContain('alert_document');
    expect(host).toMatchObject({
      euidFromExtraction: null,
      euidForLookup: 'host:h-1',
      createFromSingleAlert: { accepted: true, euid: 'host:h-1' },
    });
  });
});
