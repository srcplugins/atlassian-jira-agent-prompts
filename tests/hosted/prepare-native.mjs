// Configures the company-managed fixture space in the app on a new site, as the journeys expect:
//   NATIVE_PREPARE=1 node tests/hosted/prepare-native.mjs
// Its health is read first and nothing is done when a prompt type is configured. Otherwise the
// owner's session runs the app's own configuration: the Prompt work type (the existing one, or a
// new one named Prompt) with the field on Task's screens. The review must list no shared scheme
// or screen change (the space's schemes are its own); Apply is pressed once, after the intent is
// journaled, and a journal left before `verified` stops a rerun until inspected.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import {
  activeTarget,
  fixtureProject,
  siteFor,
} from '@srcplugins/atlassian-forge-test-framework/core';
import { client, tokenRequest } from '@srcplugins/atlassian-forge-test-framework/jira';
import { expect } from './support/expect.mjs';
import { agentPromptsFixture } from './support/fixture.mjs';
import { spaceHealth, spaceSettings } from './support/space-settings.mjs';
import { chooseScreenTypes, nextStep, reviewStep } from './support/configuration-dialog.mjs';

assert.equal(process.env.NATIVE_PREPARE, '1', 'Explicit fixture preparation required');
const target = activeTarget();
assert.equal(target.host, siteFor('primary'), 'The fixture space lives on the primary site');
const key = fixtureProject(agentPromptsFixture);
const journal = `${target.directory}/native-configuration-${key}.json`;
const save = (data) => writeFileSync(journal, JSON.stringify({ key, ...data }), { mode: 0o600 });
const request = await tokenRequest();
const api = client(request);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const project = await api(`/project/${key}`);
  assert.ok(project, `Marked space required: ${key}`);
  const page = await (
    await browser.newContext({ storageState: target.auth, viewport: { width: 1400, height: 1100 } })
  ).newPage();
  const configured = async () => (await spaceHealth(page, project)).state?.data?.type;
  if (await configured()) console.log(`${key}: prompt type configured`);
  else {
    if (existsSync(journal) && JSON.parse(readFileSync(journal, 'utf8')).status !== 'verified')
      throw Error(`Unresolved configuration ${journal}; inspect the space's setup before retry`);
    await spaceSettings(page, key);
    const search = page.getByRole('textbox', { name: 'Find a space', exact: true });
    await expect(search).toBeEnabled({ timeout: 60_000 });
    await search.fill(key);
    await page.getByRole('checkbox', { name: `Select ${key}`, exact: true }).click();
    await page.getByRole('button', { name: 'Configure selected', exact: true }).click();
    const existing = project.issueTypes.some((t) => t.name === 'Prompt');
    await page.getByRole('combobox', { name: 'Prompt work type', exact: true }).click();
    if (existing) {
      await page.getByRole('option', { name: 'Use an existing type', exact: true }).click();
      await page.getByRole('combobox', { name: 'Existing type', exact: true }).click();
      await page.getByRole('option', { name: 'Prompt', exact: true }).click();
    } else {
      await page.getByRole('option', { name: 'Create a new type', exact: true }).click();
      await page.getByRole('textbox', { name: 'New type name', exact: true }).fill('Prompt');
    }
    await nextStep(page);
    await chooseScreenTypes(page, key, 'Task');
    await reviewStep(page);
    assert.equal(
      await page.getByRole('checkbox', { name: /I approve the shared/ }).count(),
      0,
      'The review lists a shared change; configure the space by hand after inspecting it',
    );
    mkdirSync(target.directory, { recursive: true });
    save({ status: 'applying', type: existing ? 'existing' : 'new' });
    await page.getByRole('button', { name: 'Apply changes', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Configuration complete', exact: true }),
    ).toBeVisible({ timeout: 120_000 });
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    assert.ok(await configured(), 'The space reports no prompt type after the configuration');
    save({ status: 'verified' });
    console.log(`${key}: configured with the Prompt type and Task screens`);
  }
} finally {
  await browser.close();
  await request.dispose();
}
