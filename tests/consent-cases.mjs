// Inputs for the shared needs-consent contract (tests/consent.test.mjs): what reaches each host
// request. One company-managed space, TEAM (10000), is set up with the prompt type Prompt (10050)
// and the Agent Prompts field on its Bug (10004) screens; the field opens on the Bug TEAM-7
// (20001), and TEAM-2 (20002) and TEAM-3 (20003) are prompts.
import { hash } from '../src/service.ts';
import { fieldType, storageEntity } from '../src/names.ts';

const space = '10000';
const promptType = '10050';
const bugType = '10004';
const field = 'customfield_10100';
const screen = '10400';
const tab = '10500';
const reply = (body) => ({ body });
const doc = (text) => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const stored = (key, value) => ({ key, value, entityName: storageEntity });

const permissions = reply({
  permissions: {
    ADMINISTER: { key: 'ADMINISTER', havePermission: true },
    EDIT_ISSUES: { key: 'EDIT_ISSUES', havePermission: true },
  },
});
const types = [
  { id: bugType, name: 'Bug', subtask: false, hierarchyLevel: 0 },
  { id: promptType, name: 'Prompt', subtask: false, hierarchyLevel: 0 },
];
const project = reply({
  id: space,
  key: 'TEAM',
  name: 'Team',
  projectTypeKey: 'software',
  style: 'classic',
  issueTypes: types,
});
// The app's environment in the fake Forge runtime (tests/support/forge-entry.mjs).
const fields = reply([
  { id: 'summary', name: 'Summary', schema: { type: 'string', system: 'summary' } },
  {
    id: field,
    name: 'Agent Prompts',
    schema: {
      type: 'array',
      custom: fieldType(
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000002',
      ),
    },
  },
]);
const issue = (id, key, type, summary, text) =>
  reply({
    id,
    key,
    fields: {
      project: { id: space },
      issuetype: { id: type },
      summary,
      description: doc(text),
      updated: '2026-11-30T10:00:00.000+0000',
      status: { statusCategory: { key: 'new' } },
      [field]: [],
    },
  });
const workItem = issue('20001', 'TEAM-7', bugType, 'Checkout fails', 'Steps to reproduce.');
const reviewPrompt = issue('20002', 'TEAM-2', promptType, 'Review', 'Review the change.');
const triagePrompt = issue('20003', 'TEAM-3', promptType, 'Triage', 'Triage the report.');
const search = reply({
  isLast: true,
  issues: [
    {
      id: '20002',
      key: 'TEAM-2',
      fields: { summary: 'Review', project: { id: space }, issuetype: { id: promptType } },
    },
  ],
});

// What a review of TEAM reads: the work type scheme, then the Bug and Prompt screens (one shared
// default screen without the field), then who uses that screen.
const scheme = [
  reply({ isLast: true, values: [{ issueTypeScheme: { id: '10150' }, projectIds: [space] }] }),
  reply({
    isLast: true,
    values: [
      {
        id: '10150',
        name: 'TEAM: Scrum Issue Type Scheme',
        isDefault: false,
        projects: { isLast: true, total: 1, values: [{ id: space, key: 'TEAM', name: 'Team' }] },
      },
    ],
  }),
];
const screenUses = [
  reply({
    isLast: true,
    values: [{ issueTypeScreenScheme: { id: '10200' }, projectIds: [space] }],
  }),
  reply({
    startAt: 0,
    isLast: true,
    values: [{ issueTypeId: 'default', issueTypeScreenSchemeId: '10200', screenSchemeId: '10300' }],
  }),
  reply({ isLast: true, values: [{ id: 10300, screens: { default: Number(screen) } }] }),
];
const screens = reply({
  isLast: true,
  values: [{ id: Number(screen), name: 'TEAM: Scrum Default Screen' }],
});
const tabs = reply([{ id: Number(tab), name: 'Field Tab' }]);
const tabFields = reply([
  { id: 'summary', name: 'Summary' },
  { id: 'description', name: 'Description' },
]);
const screenImpact = [
  reply({
    startAt: 0,
    isLast: true,
    total: 1,
    values: [
      {
        id: 10300,
        screens: { default: Number(screen) },
        issueTypeScreenSchemes: { isLast: true, values: [{ id: '10200' }] },
      },
    ],
  }),
  reply({ startAt: 0, isLast: true, values: [{ id: space, key: 'TEAM', name: 'Team' }] }),
];
const review = [
  reply(types),
  ...scheme,
  fields,
  ...screenUses,
  screens,
  tabs,
  tabFields,
  ...screenImpact,
];
// Where the field is once it has been added.
const fieldScreens = reply({
  startAt: 0,
  isLast: true,
  values: [{ id: Number(screen), name: 'TEAM: Scrum Default Screen', tab: { id: Number(tab) } }],
});
// The one change that review finds: add the field to the screen.
const addField = {
  action: 'add',
  tab,
  field,
  types: [bugType],
  screen: { id: screen, name: 'TEAM: Scrum Default Screen' },
  record: 0,
  impact: { spaces: 1, shared: false, digest: hash([space]) },
};

const setup = stored(`config-${space}`, {
  revision: 1,
  data: { type: promptType, screenTypes: [bugType], refreshAfterSave: true },
});
// A configuration step that created no type yet and stopped two hours ago without an outcome.
const unfinished = stored(`config-${space}`, {
  revision: 1,
  data: {
    type: promptType,
    pending: { type: promptType, scheme: '10150', started: Date.now() - 2 * 3_600_000 },
  },
});
// The work item's saved prompts: TEAM-2, which search lists, and TEAM-3, which it reads by ID.
const saved = stored('issue-20001', {
  revision: 1,
  data: { ids: ['20002', '20003'], keys: ['TEAM-2', 'TEAM-3'] },
});
const run = {
  id: 'run-1',
  owner: hash(['run', 'run-key']),
  input: { type: promptType, reloadAfterSave: 'keep' },
  entries: [
    {
      projectId: space,
      fingerprint: '0'.repeat(64),
      screenTypes: [bugType],
      status: 'waiting',
      // An earlier step made the type change, so the step makes the reviewed screen change.
      remaining: [addField],
    },
  ],
  index: 0,
  status: 'ready',
  started: Date.parse('2026-11-30T10:00:00Z'),
};
// An earlier save sent to Jira two hours before the check, whose outcome Jira doesn't show.
const pendingSave = stored('issue-20001', {
  revision: 2,
  data: {
    ids: [],
    pending: {
      ids: ['20002'],
      keys: ['TEAM-2'],
      before: hash(['earlier']),
      after: hash(['later']),
      beforeField: hash(['field', []]),
      attemptId: 'attempt-1',
      phase: 'submitted',
      started: Date.now() - 2 * 3_600_000,
    },
  },
});

export const context = {
  accountId: 'consent-user',
  extension: {
    type: 'jira:issueContext',
    project: { id: space, key: 'TEAM' },
    issue: { id: '20001' },
  },
};
export const resolvers = {
  'settings-projects': {
    answers: [
      permissions,
      reply({
        startAt: 0,
        isLast: true,
        values: [{ id: space, key: 'TEAM', name: 'Team', style: 'classic' }],
      }),
    ],
  },
  'configuration-status': { answers: [permissions] },
  'configuration-options': {
    payload: { projectId: space },
    storage: [setup],
    answers: [permissions, permissions, project],
  },
  'configuration-preview': {
    payload: {
      projectId: space,
      type: promptType,
      reloadAfterSave: 'keep',
      screenTypes: [bugType],
    },
    storage: [setup],
    answers: [permissions, permissions, project, ...review],
  },
  'configuration-start': {
    payload: {
      type: promptType,
      reloadAfterSave: 'keep',
      entries: [{ projectId: space, fingerprint: 'a'.repeat(64), screenTypes: [bugType] }],
      revision: 0,
    },
    answers: [permissions],
  },
  'configuration-stop': {
    payload: { id: 'run-1', revision: 1, key: 'run-key' },
    storage: [stored('configuration-batch', { revision: 1, data: run })],
    answers: [permissions],
  },
  'settings-resolve': {
    payload: { projectId: space, revision: 1, acknowledged: true },
    storage: [unfinished],
    answers: [permissions, project],
  },
  'settings-preferences': {
    payload: { projectId: space, revision: 1, refreshAfterSave: false },
    storage: [
      setup,
      stored('configuration-batch', { revision: 2, data: { ...run, status: 'complete' } }),
    ],
    answers: [permissions, project],
  },
  setup: { answers: [project] },
  search: {
    payload: { query: 'review' },
    storage: [setup],
    answers: [project, search],
  },
  'resolve-save': {
    payload: { revision: 2, fingerprint: 'f'.repeat(64), acknowledged: true },
    storage: [pendingSave],
    answers: [permissions, fields, workItem],
  },
  save: {
    payload: { ids: ['20002'], revision: 0 },
    storage: [setup],
    answers: [project, fields, workItem, permissions, reviewPrompt, workItem],
  },
  'configuration-catalog': { answers: [permissions] },
  'configuration-advance': {
    payload: { id: 'run-1', revision: 1, key: 'run-key' },
    storage: [setup, stored('configuration-batch', { revision: 1, data: run })],
    answers: [
      permissions,
      permissions,
      project,
      ...review,
      // The step adds the field, then reads the screen to confirm it.
      reply({ id: field, name: 'Agent Prompts' }),
      screens,
      fieldScreens,
    ],
  },
  'settings-health': {
    payload: { projectId: space },
    storage: [setup],
    answers: [
      permissions,
      project,
      reply(types),
      ...scheme,
      fields,
      reply({
        startAt: 0,
        maxResults: 200,
        total: 2,
        fields: [{ fieldId: 'summary' }, { fieldId: 'description' }],
      }),
      ...screenUses,
      screens,
      fieldScreens,
    ],
  },
  'settings-recover': {
    payload: { projectId: space },
    storage: [unfinished],
    answers: [permissions, project, reply(types)],
  },
  load: {
    storage: [setup, saved],
    answers: [project, fields, workItem, search, triagePrompt],
  },
  'save-status': {
    storage: [pendingSave],
    answers: [fields, workItem, permissions, permissions],
  },
};
// These handle the needs-consent error themselves instead of letting Forge show its access prompt.
export const excluded = {
  'configuration-catalog': 'Temporary: reports the work type list as unavailable',
  'configuration-advance': 'Temporary: reports the screens as needing attention',
  'settings-health': 'Temporary: reports a failed check',
  'settings-recover': 'Temporary: reports that the recorded type could not be checked',
  load: 'Temporary: reports a search error, or leaves out the saved prompt',
  save: 'Temporary: reports that the save could not be confirmed',
  'save-status': 'Temporary: reports no administrator permission',
};
export const functions = {
  searchPrompts: [
    {
      args: [{ projectKey: 'TEAM', query: 'review' }, { principal: { accountId: 'consent-user' } }],
      storage: [setup],
      answers: [project, project, search],
    },
    {
      args: [
        { projectKey: 'TEAM', promptKey: 'TEAM-3' },
        { principal: { accountId: 'consent-user' } },
      ],
      storage: [setup],
      answers: [project, project, triagePrompt],
    },
  ],
};
