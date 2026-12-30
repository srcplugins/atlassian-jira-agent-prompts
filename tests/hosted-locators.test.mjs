import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// A hosted assertion that waits for app text the app no longer renders fails only after a deploy
// and minutes of live setup. Every literal text locator in tests/hosted must therefore match the
// app source, unless Jira, fixture data or a computed value supplies the text.
const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
const app = files('src')
  .filter((path) => /\.(ts|tsx|mjs)$/.test(path))
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');
const notAppText = new Map([
  ['/remove.*Error handling/i', 'the picker remove button for a fixture prompt'],
  ['/remove.*Unavailable prompt/i', 'the picker remove button; the label is a template literal'],
  ["'2/5 selected · Unsaved changes'", 'computed selection count'],
  ["'1/5 selected · Unsaved changes'", 'computed selection count'],
  ['/^0\\/5 selected/', 'computed selection count'],
  ["'Owner only'", 'issue security level the access runner creates in Jira'],
  ["'Description section'", 'Jira’s work item view'],
  ["'Edit Description, edit'", 'Jira’s work item view'],
  ["'Configure 2 spaces'", 'computed button label'],
  ['/^Agent Prompts to /', 'review change line; the field name is computed'],
  ['/^Description to /', 'review change line; the field name is computed'],
  ['/^Summary to /', 'review change line; the field name is computed'],
  ['/^Agent Prompts from /', 'review change line; the screen name is a template literal'],
  [
    '/^Agent Prompts on .+ \\(added outside the app\\)$/',
    'review change line; the screen name is a template literal',
  ],
  [
    '/^Agent Prompts on .+ \\(another configured space uses it\\)$/',
    'review change line; the screen name is a template literal',
  ],
  ["'Agent Prompts added'", 'shared screen effect; the field name is computed'],
  ['/^(Blocked|Could not be reviewed): /', 'review result; the reason is a template literal'],
  [
    '/^Could not be reviewed: Jira request failed \\(HTTP 5\\d\\d\\)/',
    'review result; JiraError in src/shared/jira.mjs fills in the status',
  ],
  ['/^\\d+ of 20 screen changes made$/', 'computed step progress'],
  [
    '/^Jira request failed \\(HTTP 5\\d\\d\\)/',
    'request error; the requester in src/integration.ts fills in the status',
  ],
  ["'Field Tab'", 'screen tab the setup runner creates in Jira'],
  ['/^Team-managed \\(\\d+\\)$/', 'space kind tab; the count is computed'],
  ['/^Select (?!all )/', 'space row checkbox; the space key is a template literal'],
  ["'Task'", 'layout column; Jira names the work type'],
  ['/^Show (company|team)-managed$/', 'search hint button; the kind name is computed'],
  ['/^Configure 1 team-managed space$/', 'dialog title; the count is computed'],
  ['/^Create/', "Jira's Create form"],
  ["'Type: Task'", "Jira's Create form work type button"],
  ['/^Type: /', "Jira's Create form work type button"],
  ["'Select label'", "Jira's default editor for a list field, which the app replaces"],
  ['/^Agent Prompts/', "the field's name as Jira labels it on the work item"],
  ['/^Close/', "Jira's Create form close button"],
  ['/^Reporter/', "a field label near the end of Jira's Create form"],
  ['/expand content/i', "the expand toggle in Jira's Description editor"],
  ["'Switch to sidebar'", "the button on Jira's work item modal over a board"],
  ["'Jira work item'", "the heading of Jira's work item side panel on a board"],
  ["'Switch view'", 'the view menu on the newer work item modal over a board'],
  ["'Sidebar'", "that menu's choice that moves the work item to the board's side panel"],
]);
const locator =
  /(?:getByText|\bline|getByLabel|getByPlaceholder|toContainText|toHaveText|hasText:|name:)\s*\(?\s*('(?:[^'\\]|\\.)*'|\/(?:[^/\\\n]|\\.)+\/[a-z]*)/g;
// Runners that only drive Jira's own pages, doing a space administrator's manual setup, locate
// Jira's labels and never app text.
const jiraPagesOnly = new Set([join('tests', 'hosted', 'prepare-team-managed.mjs')]);

test('hosted text locators match text the app renders', () => {
  const found = files('tests/hosted')
    .filter((path) => path.endsWith('.mjs') && !jiraPagesOnly.has(path))
    .flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(locator)].map((m) => ({ path, literal: m[1] })),
    );
  assert.ok(found.length > 100, 'Locator scan found too few literals');
  const stale = found.filter(({ literal }) => {
    if (notAppText.has(literal)) return false;
    if (literal.startsWith("'")) return !app.includes(literal.slice(1, -1).replaceAll("\\'", "'"));
    const [, body, flags] = literal.match(/^\/(.*)\/([a-z]*)$/);
    return !new RegExp(body, flags.replace('g', '')).test(app);
  });
  assert.deepEqual(
    stale.map(({ path, literal }) => `${path}: ${literal}`),
    [],
    'Update the hosted test, or list the text with its source',
  );
  for (const literal of notAppText.keys())
    assert.ok(
      found.some((entry) => entry.literal === literal),
      `Unused exception ${literal}`,
    );
});

// A site can have a development and a production installation, each with its own field named
// Agent Prompts, so a lookup or locator by name can find the other installation's field. Only
// support/field.mjs finds the field (by this installation's app and environment) and its read view
// (by field ID).
test('hosted tests find the field through support/field.mjs', () => {
  const helper = join('tests', 'hosted', 'support', 'field.mjs');
  const direct = files('tests/hosted')
    .filter((path) => path.endsWith('.mjs') && path !== helper)
    .filter((path) =>
      /\(\s*'\/field'\s*\)|inline-edit-read-view-container/.test(readFileSync(path, 'utf8')),
    );
  assert.deepEqual(direct, [], 'Use agentPromptsField and fieldReadView');
  assert.match(readFileSync(helper, 'utf8'), /inline-edit-read-view-container/);
});

// Outside the Playwright test runner `expect` waits only 5 s, and hosted Jira often takes longer, so
// runners and support modules assert through the shared 30 s `expect`.
test('hosted runners assert with the shared expect timeout', () => {
  const direct = files('tests/hosted')
    .filter((path) => path.endsWith('.mjs') && !path.endsWith('.spec.mjs'))
    .filter((path) => path !== join('tests', 'hosted', 'support', 'expect.mjs'))
    .filter((path) =>
      /import\s*\{[^}]*\bexpect\b[^}]*\}\s*from\s*'(?:@playwright\/test|@srcplugins\/atlassian-forge-test-framework\/\w+)'/.test(
        readFileSync(path, 'utf8'),
      ),
    );
  assert.deepEqual(direct, [], 'Import expect from tests/hosted/support/expect.mjs');
});

// Playwright's toPass() has no time limit unless given one, so a retry that can't succeed hangs a
// runner instead of failing it. Every toPass in tests/hosted names its own timeout.
test('hosted retries name their own timeout', () => {
  const unbounded = files('tests/hosted')
    .filter((path) => path.endsWith('.mjs'))
    .flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(/\.toPass\(([^)]*)\)/g)]
        .filter(([, options]) => !/\btimeout\s*:/.test(options))
        .map(() => path),
    );
  assert.deepEqual(unbounded, [], 'Pass { timeout } to every toPass()');
});
