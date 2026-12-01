/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import {
  DIAGNOSE_MISSING_ENTITY_TOOL_ID,
  EXPLAIN_DOCUMENT_ENTITY_IDS_TOOL_ID,
  EXPLAIN_ENTITY_RISK_SCORE_TOOL_ID,
  GET_ENTITY_STORE_HEALTH_TOOL_ID,
  GET_RISK_ENGINE_HEALTH_TOOL_ID,
} from './constants';

export const MISSING_RISK_SCORE_PLAYBOOK = `# Why does this entity have no risk score?

Risk scoring runs as the \`risk-score\` entity maintainer, by default once an hour. It reads alerts in the configured window, computes an entity id (EUID) from each alert, and writes a score only for EUIDs that exist in the Entity Store. A score whose entity is not in the store is dropped, unless the maintainer can create the entity from the alert (see the last step).

Work through these checks in order and stop at the first one the evidence confirms.

1. **Is risk scoring running at all?** Call ${GET_RISK_ENGINE_HEALTH_TOOL_ID}.
   - Maintainer not installed, stopped, or with a recent \`lastErrorTimestamp\`: report it. To start it: \`POST kbn:/internal/security/entity_store/entity_maintainers/init?apiVersion=2 {"autoStart":true}\`.
   - License below Platinum: scoring is skipped without an error.
   - \`riskIndexFreshness\` shows when each entity type was last scored. A type that stopped long ago while others are current points at that type's run (often a timeout on the user type).
   - The task can report success while writing nothing. If \`lastRunSummary\` shows 0 scores calculated, keep going.
2. **Is the alert window or filter excluding everything?** In the same result:
   - A zero-width \`range\` (start equals end, for example \`now/M\` to \`now/M\`) means nothing is ever scored. Fix: \`PUT kbn:/api/risk_score/engine/saved_object/configure {"range":{"start":"now-30d","end":"now"}}\`.
   - \`alertFunnel\`: alerts in window, then those with \`kibana.alert.risk_score\`, then those not excluded by workflow status. Closed alerts are excluded by default. Custom \`filter\` or \`filters\` can also remove alerts.
3. **Do this entity's alerts resolve to its EUID?** Call ${EXPLAIN_ENTITY_RISK_SCORE_TOOL_ID} with the entity.id.
   - \`matchingAndEligible > 0\`: alerts do match. If the score is still missing, the next maintainer run should write it, unless the run is failing (step 1).
   - \`caseMismatch\`: EUIDs are compared as exact strings. \`Jane.Doe@corp.com\` and \`jane.doe@corp.com\` are different entities. Fix: make the alert carry the value with the same casing as the entity, or normalize both sources with an ingest pipeline.
   - \`differentNamespace\`: the alert's \`event.module\` (or \`data_stream.dataset\`) maps to a different namespace than the entity. For example an alert from a custom rule with \`user.email\` but no \`event.module\` cannot match \`user:<email>@active_directory\`. Fix: enrich the alert with the \`event.module\` of the identity provider that owns the entity.
   - \`noIdentityForEntityType\`: the alert lacks the fields this entity type needs, for example a local user needs both \`user.name\` and \`host.id\`. Fix: map the missing field in the source logs (for example the agent or machine id into \`host.id\`).
   - \`differentIdentity\`: the alert identifies a different entity. Check \`alertEuid\` against the entity list; this is often a different identity provider account for the same person, which entity resolution links.
   - Multi-valued fields: only the first value is used. An alert with \`event.type: ["info","user"]\` may resolve differently than expected.
   - \`alertsExamined: 0\`: no alert in this space shares an identity value with the entity. Risk scoring only uses alerts from the current space, and the tool only reads those. Ask whether the detection rules that should alert on this entity run in a different space. Do not search other spaces' alerts to find out; the user can open the chat in that space and ask there.
4. **Is the entity in the store?** If \`entityInStore\` is false, or alerts resolve to an EUID that is not in the store, the score is being dropped because the entity was never created. Follow './missing_entity_playbook' with the alert's identity fields. \`lastRunSummary.byEntityType.<type>.scoresDroppedNotInStore\` shows how many scores were dropped this way in the last run.
5. **Create-if-missing.** The risk score maintainer can create a missing entity from a single alert. This is controlled by the \`riskScoreCreateMissingEntitiesEnabled\` experimental flag, which is on by default; \`entitiesCreated > 0\` in \`lastRunSummary.byEntityType.<type>\` shows it ran. Only local users (\`user.name\` and \`host.id\`, not a service account name), hosts with \`host.id\` and services qualify. Identity provider users (Okta, Entra ID, Active Directory) are never created from alerts, even when \`user.email\` is set, and are counted in \`entitiesCreateSkipped\`; they only exist once inventory (\`event.kind: asset\`) is ingested. This explains why a local user can be scored without any source logs while an Okta user with the same alerts is not. For one alert, ${EXPLAIN_DOCUMENT_ENTITY_IDS_TOOL_ID} reports the decision in \`createFromSingleAlert\`.

After a fix, scoring picks up on the next hourly run. To run it now: \`POST kbn:/internal/security/entity_store/entity_maintainers/run/risk-score?apiVersion=2\`, then call ${GET_RISK_ENGINE_HEALTH_TOOL_ID} again and compare \`riskIndexFreshness\`.

Other notes:
- Alert risk enrichment (\`user.risk.*\` and \`host.risk.*\` on alerts) is written when the alert is created. Older alerts are not re-enriched.
- Scores do not drop to zero when all alerts close unless reset-to-zero is enabled.
`;

export const MISSING_ENTITY_PLAYBOOK = `# Why isn't this user, host or service in the Entity Store?

The Entity Store creates entities from source logs through scheduled log extraction tasks, one per entity type, every minute by default. A document becomes an entity only if it is in an index that extraction reads, passes the creation gate for its type, is not dropped by volume caps, and arrives before extraction moves past its timestamp.

1. **Search by the identity value.** Call ${DIAGNOSE_MISSING_ENTITY_TOOL_ID} with the field and value. If the user gave an entity name, try \`user.name\` or \`host.name\` first.
2. **Already in the store under another id?** \`entityStoreMatches\` lists entities that carry the value, ignoring case. Common surprises:
   - A local user (\`user:<name>@<host.id>@local\`) instead of an identity provider user, or the reverse.
   - The same person under several identity providers (okta, active_directory, entra_id), which stay separate until entity resolution links them.
   - Different casing, which produces a different entity.
3. **Are there source logs at all?** If \`sourceLogsInScope\` is empty:
   - \`sourceLogsOutsideScope\` lists indices that have the value but that extraction does not read. Fix: add the pattern to \`additionalIndexPatterns\`, or remove it from \`excludedIndexPatterns\`, with \`PUT kbn:/api/security/entity_store {"logExtraction":{...}}\`. These lists replace the existing values.
   - Neither has matches: the value is not in any log in the window. Ask for the exact value and where it was seen.
4. **Does the document pass the creation gate?** For each sample, \`passesCreationGate\` and \`euidIfCreated\` say whether it can create an entity. If it cannot, explain why using './entity_creation_rules' and the sample's \`identityContext\`. Typical causes:
   - Identity provider data without \`event.kind: asset\`. Activity logs (sign-ins, authentication) only enrich users that already exist; inventory integrations such as the Entity Analytics Okta, Entra ID and Active Directory integrations create them.
   - A local user without \`host.id\`, a service account name, or \`event.outcome: failure\`.
   - Custom sources that lack \`event.module\` and \`data_stream.dataset\`, so the namespace cannot be derived.
5. **Did extraction skip it?** For samples that pass the gate but whose EUID is not in the store (\`euidExistsInStore: false\`):
   - \`ingestedAfterExtractionDelay\`: the document arrived (\`event.ingested\`) more than the extraction \`delay\` after its \`@timestamp\`. Extraction had already moved past it. Fix: raise \`delay\` above the typical ingest lag, for example \`PUT kbn:/api/security/entity_store {"logExtraction":{"delay":"10m"}}\`, or set \`@timestamp\` from \`event.ingested\` in the ingest pipeline.
   - \`notYetReachedByExtraction\`: extraction has not reached this timestamp yet. Check lag with './store_health_playbook'.
   - Otherwise the likely cause is the volume cap. With \`maxLogsPerWindowCapBehavior: drop\` (the default), logs past \`maxLogsPerWindow\` in a window are skipped. Follow './store_health_playbook'.
6. **Prove it.** Give the user the sample's \`forceExtraction\` request. It extracts a 10-minute window around the document. If the entity appears afterwards, the data is fine and the scheduled extraction missed it (delay, cap or lag). If it does not, the document fails the gate or is out of scope. Check the response for \`count\`, \`scannedIndices\`, \`logsProcessed\` and \`logsCapApplied\`.
`;

export const STORE_HEALTH_PLAYBOOK = `# Is the Entity Store healthy, and is extraction keeping up?

Call ${GET_ENTITY_STORE_HEALTH_TOOL_ID} and work through \`findings\`, then the details below.

1. **Engines.** Each engine (user, host, service, generic) should be \`started\`. A stored \`error\` with \`action: extractLogs\` shows the last extraction failure. Common messages:
   - \`index_not_found_exception\`: an exact index name in scope does not exist (see \`indexScope.missingExactIndices\`). One missing exact name breaks every extraction query. Fix: remove it from the security data view or default index setting, then restart: \`PUT kbn:/api/security/entity_store/start {}\`. Stopped engines do not resume on their own.
   - \`verification_exception\` about a field mapped as different types: a mapping conflict between source indices. Exclude the conflicting pattern or fix the mapping.
   - \`Request timed out\` or \`Request aborted\`: the extraction query took longer than the task timeout (59s). See step 3.
   - An engine without \`lastExecutionTimestamp\` has never finished a run.
2. **Lag.** \`extractionLagMs\` is how far the extraction checkpoint is behind now. A few minutes is normal (\`delay\` plus \`frequency\`). Lag that keeps growing means extraction cannot keep up. When lag passes 1.5 times \`lookbackPeriod\` (\`backlogWillBeSkipped\`), extraction skips the backlog and restarts from recent data, so entities that only appear in the skipped logs are never created.
   - User extraction can run as two processes: priority (\`event.kind: asset\` logs, never dropped) and non-priority (all other logs, which can be sampled or dropped). Check both.
3. **Volume.** With \`maxLogsPerWindowCapBehavior: drop\`, logs past \`maxLogsPerWindow\` in each window are never extracted. High-volume sources that carry user or host fields (firewall, Windows security, EDR telemetry) use up the budget first. Options, from least to most impact:
   - Exclude high-volume indices that do not produce useful entities, for example sources without \`host.id\` when local users are what's missing: add them to \`excludedIndexPatterns\` (keep existing entries).
   - Switch to \`"maxLogsPerWindowCapBehavior": "defer"\`, which processes everything but lets lag grow during peaks.
   - Raise \`maxLogsPerWindow\` moderately. Each run must still finish within the timeout, so very large caps cause timeouts.
   - Lower \`maxTimeWindowSize\` or \`maxLogsPerPage\` if single queries time out.
4. **Tasks.** \`extractionTasks\` with \`overdueMs\` mean Task Manager is not running them on time, often because it is saturated. Many spaces with the Entity Store enabled multiply the number of extraction tasks.
5. **Index scope.** \`indexScope\` shows the data view patterns, \`additionalIndexPatterns\` and \`excludedIndexPatterns\`. If the security data view is missing, extraction falls back to \`logs-*\`. Broad patterns that include frozen or cold tiers make queries slow.
6. **Kibana logs.** The tools cannot read Kibana logs. If the cause is still unclear, ask the user to search Kibana logs for: \`Extraction sub-window capped\` (a growing \`behind\` value means falling behind), \`volume cap reached\`, \`Extraction lag exceeded\`, \`Logs extraction failed\`, and \`entity dropped from bulk operation\` (mapping problems on individual fields). On Elastic Cloud these are in the monitoring deployment's \`elastic-cloud-logs-*\` with \`service.type: kibana\`.

Config changes go through \`PUT kbn:/api/security/entity_store {"logExtraction":{...}}\` and apply on the next run. To check a change, run force extraction over a short recent window: \`POST kbn:/internal/security/entity_store/<type>/force_log_extraction?apiVersion=2 {"fromDateISO":"...","toDateISO":"..."}\`. In the response, \`logsCapApplied: true\` means the cap was hit and \`scannedIndices\` shows what was read. If the request times out, halve the window.
`;

export const DOCUMENT_ENTITY_IDS_PLAYBOOK = `# Which entity IDs does this document produce?

Use this when the user pastes a log or alert document and asks which entity ID (EUID) it produces, or why it produces none.

1. **Explain the document.** Call ${EXPLAIN_DOCUMENT_ENTITY_IDS_TOOL_ID} with the pasted JSON as \`document\`, exactly as given. A whole hit (with \`_index\` and \`_source\`) is better than the source alone, because the tool can then check the index. If the user asks about one entity type, pass it in \`entityTypes\`. If the JSON is invalid or truncated, ask the user to paste it again.
2. **Give the EUIDs, per entity type.** For each entry in \`entities\`:
   - \`euidFromExtraction\`: the entity log extraction creates or updates from this document.
   - \`euidForLookup\`: the entity risk scoring and enrichment resolve the document to. It can exist when \`euidFromExtraction\` is null, for example identity provider activity logs that only update existing users.
   - \`identityFieldsUsed\`: the fields and values the EUID was built from. Explain the result with these and './entity_creation_rules', for example "\`user.name\` and \`host.id\` are both set, so this is a local user".
3. **Explain each null EUID.** Use \`findings\`, quoting the field values from \`identityContext\`:
   - \`event_outcome_failure\`, \`no_user_identity_fields\`, \`no_host_identity_fields\`, \`no_service_name\`: the document carries no usable identity for that type.
   - \`not_inventory_document\`: an identity provider user is only created from \`event.kind: asset\` documents. This one only updates the user if it already exists (\`existsInStore.euidForLookup\`).
   - \`no_host_id\`, \`service_account_name\`: why the user is not a local user. Say which EUID it gets instead.
   - \`namespace_unknown\`, \`host_id_missing\`: the EUID exists but may not match what the user expects, so the same person or machine can end up as separate entities.
4. **Alerts.** When \`document.isAlert\` is true, say that log extraction never reads alerts, so an alert never creates an entity. Risk scoring resolves it to \`euidForLookup\` and scores that entity only if it exists in the store (\`existsInStore.euidForLookup\`). \`createFromSingleAlert\` says whether creating missing entities could create it; with \`accepted: false\`, explain \`reason\` (\`user_not_local_namespace\` means only local users can be created from one alert, and \`host_missing_host_id\` means the host needs \`host.id\`). If the entity is missing, follow './missing_entity_playbook' with the source logs behind the alert.
5. **Logs whose EUID is not in the store.** If \`euidFromExtraction\` is set but \`existsInStore.euidFromExtraction\` is false:
   - \`indexReadByExtraction: false\`: extraction does not read this index. See step 3 of './missing_entity_playbook' for the fix.
   - \`timing.ingestedAfterExtractionDelay\` or \`timing.notYetReachedByExtraction\`: see step 5 of './missing_entity_playbook'.
   - Otherwise, give the \`timing.forceExtraction\` request so the user can prove it (step 6 of './missing_entity_playbook').
6. **Data caveats.** Mention \`convertedToStrings\` (numeric or boolean identity values, which extraction reads as strings) and \`multiValuedFieldsFirstValueUsed\` (only the first value counts). Values are never lowercased or trimmed, so a value that differs only in case or whitespace produces a different entity.
`;

export const ENTITY_CREATION_RULES = `# Entity creation rules and EUIDs

These rules decide whether a source document creates an entity and what its entity id (EUID) is. Risk scoring computes the same EUID from alerts and matches it as an exact string.

## Hosts

- EUID: \`host:<value>\` from the first present of \`host.id\`, \`host.name\`, \`host.hostname\`.

## Users

A document either creates a high-confidence identity provider user, a medium-confidence local user, or nothing.

**High-confidence (identity provider) users**
- Created only from inventory documents: \`event.kind: asset\`. Some earlier releases also accepted \`event.category: iam\` with an \`event.type\` of user, creation, deletion or group. Activity logs never create these users; they only enrich users that already exist.
- Namespace from \`event.module\`, or the first part of \`data_stream.dataset\`:
  - \`okta\`, \`entityanalytics_okta\` → \`okta\`
  - \`azure\`, \`entityanalytics_entra_id\` → \`entra_id\`
  - \`o365\`, \`o365_metrics\` → \`microsoft_365\`
  - \`entityanalytics_ad\` → \`active_directory\`
  - anything else → the raw value, or \`unknown\` when both fields are empty
- EUID, using the first composition whose fields are all present:
  1. \`user:<user.email>@<namespace>\`
  2. \`user:<user.id>@<namespace>\`
  3. \`user:<user.name>@<user.domain>@<namespace>\`
  4. \`user:<user.name>@<namespace>\`

**Medium-confidence (local) users**
- Need \`user.name\` and \`host.id\`. EUID: \`user:<user.name>@<host.id>@local\`. The display name uses \`host.name\`, but the EUID uses \`host.id\`.
- Not created for service accounts (for example root, daemon, nobody, admin, jenkins, postgres, elasticsearch) or for documents with \`event.outcome: failure\`.

## Services

- EUID: \`service:<service.name>\`.

## Things that do not happen

- No case normalization: \`Jane@corp.com\` and \`jane@corp.com\` are different entities.
- No trimming of whitespace.
- No merging across namespaces: \`jane@corp.com@okta\` and \`jane@corp.com@entra_id\` stay separate until entity resolution links them.
- Multi-valued fields use only their first value.
`;
