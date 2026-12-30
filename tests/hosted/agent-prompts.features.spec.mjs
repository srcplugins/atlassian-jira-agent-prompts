import {
  editor,
  expandPrompts,
  openField,
  saveAndReload,
  snapshotJourney,
} from './support/snapshots.mjs';
import {
  expect,
  installation,
  themeTest as test,
  textContrast,
  observeAction,
  client,
  dismissOnboarding,
} from '@srcplugins/atlassian-forge-test-framework/jira';
import {
  activeTarget,
  fixtureProject,
  isMarker,
  markers,
} from '@srcplugins/atlassian-forge-test-framework/core';
import { agentPromptsFixture, teamManagedFixture } from './support/fixture.mjs';
import { agentPromptsField, fieldReadView } from './support/field.mjs';
import { spaceBoard } from './support/board.mjs';
import { modals } from './support/dialog.mjs';
import { literal } from './support/pattern.mjs';
import {
  expectSpaceSettingsRefused,
  spaceSettings,
  withReloadPreference,
} from './support/space-settings.mjs';
import { nextStep, reviewConfiguration, reviewStep } from './support/configuration-dialog.mjs';
import { typeFast } from './support/type-fast.mjs';
import {
  checkSpace,
  configureOwnType,
  details,
  globalConfiguration,
  jiraConfiguration,
  removeSetup,
} from './support/team-managed.mjs';
test.use({ fixtureApp: agentPromptsFixture });
/** A node without the localIds Jira's editors stamp, as the app copies a prompt's content. */
function unstamped(node) {
  const copy = { ...node };
  if (copy.attrs) {
    copy.attrs = { ...copy.attrs };
    delete copy.attrs.localId;
    if (!Object.keys(copy.attrs).length) delete copy.attrs;
  }
  if (node.content) copy.content = node.content.map(unstamped);
  return copy;
}
test('AP-04 real non-admin sessions cannot administer setup', async ({ browser, jiraRequest }) => {
  test.skip(
    process.env.NATIVE_IDENTITY_TESTS !== '1',
    'Explicit identity mode and saved consenting actors required',
  );
  const api = client(jiraRequest);
  const project = await api(`/project/${fixtureProject(agentPromptsFixture)}`);
  expect(isMarker(project.description, markers.browserProject(agentPromptsFixture))).toBe(true);
  const owner = await api('/myself');
  const actors = new Set([owner.accountId]);
  for (const role of ['member', 'restricted']) {
    const context = await browser.newContext({
      storageState: `${activeTarget().authDirectory}/${role}.json`,
    });
    try {
      const actorApi = client(context.request);
      const actor = await actorApi('/myself');
      expect(actor.accountId).toBeTruthy();
      expect(actors.has(actor.accountId)).toBe(false);
      actors.add(actor.accountId);
      const permissions = await actorApi(
        `/mypermissions?projectId=${project.id}&permissions=ADMINISTER,BROWSE_PROJECTS`,
      );
      expect(permissions.permissions.ADMINISTER.havePermission).toBe(false);
      expect(permissions.permissions.BROWSE_PROJECTS.havePermission).toBe(true);
      const page = await context.newPage();
      await spaceSettings(page, project.key);
      try {
        await expectSpaceSettingsRefused(page);
      } catch (error) {
        await page.screenshot({
          path: `${activeTarget().directory}/${role}-eligibility.png`,
          fullPage: true,
        });
        throw error;
      }
    } finally {
      await context.close();
    }
  }
});
for (const blank of [false, true]) {
  test(`${blank ? 'AP-03 blank Description round-trip' : 'AP-01 prompt snapshots, explicit Sync and precise removal'}`, async ({
    page,
    owned,
  }, testInfo) => {
    await inPlace(page, owned, { blank, testInfo });
  });
}
test('AP-13 retired prompt: hidden from search, kept selection still syncs', async ({
  page,
  owned,
}, testInfo) => {
  await inPlace(page, owned, { blank: false, retire: true, testInfo });
});
test('AP-15 a Description edit in Jira keeps the section syncable and removable', async ({
  page,
  owned,
}, testInfo) => {
  await inPlace(page, owned, { blank: false, editInJira: true, testInfo });
});
/** The snapshot journey with the space's reload preference off, then restored. */
function inPlace(page, owned, options) {
  return withReloadPreference(page, owned, false, (initial) =>
    snapshotJourney({ page, owned, promptType: initial.state.data.type, ...options }),
  );
}

/** Opens the space or global page, checks the owned space and returns its health. */
async function configuration(page, owned, global = false) {
  const t = installation('agent-prompts');
  if (global) await globalConfiguration(page, t);
  else await spaceSettings(page, owned.project.key);
  return checkSpace(page, t, owned.project.key, owned.project.id);
}

test('AP-02 selected space health and cancelled modal preserve Jira', async ({ page, owned }) => {
  const t = installation('agent-prompts');
  const issue = await owned.issue('Setup read-only baseline');
  const before = await owned.api(`/issue/${issue.id}?fields=description,issuetype`);
  const health = await configuration(page, owned);
  expect(health.checks.every((c) => c.ok)).toBe(true);
  await details(page, owned.project.key);
  await expect(modals(page)).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Jira configuration', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Reconfigure space', exact: true }).click();
  const plan = await reviewConfiguration(page, t);
  // The prepared company-managed space holds prompts in the site-wide Prompt work type.
  const prompt = owned.project.issueTypes.find((x) => x.name === 'Prompt' && !x.subtask);
  expect(prompt).toBeTruthy();
  expect(plan.type).toBe(prompt.id);
  const space = await owned.api(`/project/${owned.project.id}`);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Find a space', exact: true })).toBeEnabled();
  await expect(
    page.getByRole('checkbox', { name: `Select ${owned.project.key}`, exact: true }),
  ).toBeChecked();
  const after = await observeAction(
    page,
    'settings-health',
    () => page.getByRole('button', { name: 'Check selected', exact: true }).click(),
    t,
    owned.project.id,
  );
  // Cancel records no configuration and changes nothing in Jira.
  expect(after.state).toEqual(health.state);
  expect((await owned.api(`/project/${owned.project.id}`)).issueTypes).toEqual(space.issueTypes);
  expect((await owned.api(`/issue/${issue.id}?fields=description,issuetype`)).fields).toEqual(
    before.fields,
  );
});

test('AP-11 details modal keeps focus, contrast and layout in dark theme and narrow width', async ({
  page,
  owned,
  theme,
}) => {
  const t = installation('agent-prompts');
  const issue = await owned.issue('Details appearance baseline');
  const before = await owned.api(`/issue/${issue.id}?fields=description,issuetype`);
  const dialog = modals(page);
  const viewDetails = page
    .getByRole('row')
    .filter({
      has: page.getByRole('checkbox', { name: `Select ${owned.project.key}`, exact: true }),
    })
    .getByRole('button', { name: 'View details', exact: true });
  for (const [
    name,
    viewport,
  ] of /** @type {Array<[string, { width: number, height: number }]>} */ ([
    ['Dark', { width: 1440, height: 1100 }],
    ['Dark', { width: 640, height: 900 }],
    ['Light', { width: 640, height: 900 }],
  ])) {
    // The theme menu is in the account menu, which narrow layouts collapse.
    await page.setViewportSize({ width: 1440, height: 1100 });
    await theme(name);
    await page.setViewportSize(viewport);
    await configuration(page, owned);
    await expect(page.locator('html')).toHaveAttribute('data-color-mode', name.toLowerCase());
    await viewDetails.click();
    await expect(
      dialog.getByRole('heading', { name: 'Jira configuration', exact: true }),
    ).toBeVisible();
    // Measure only once the open animation has finished and the modal is fully opaque.
    await expect
      .poll(() =>
        dialog.evaluate((element) => {
          let opacity = 1;
          for (let node = element; node; node = node.parentElement)
            opacity *= Number(getComputedStyle(node).opacity);
          return opacity;
        }),
      )
      .toBe(1);
    // Focus moves into the modal, and every settings link opens a new tab.
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    const links = dialog.getByRole('link');
    expect(await links.count()).toBeGreaterThanOrEqual(2);
    for (const link of await links.all()) await expect(link).toHaveAttribute('target', '_blank');
    await textContrast(dialog.getByRole('heading', { name: 'Jira configuration', exact: true }));
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
      true,
    );
    await page.screenshot({
      path: `${activeTarget().runs}/${owned.run.state.runId}-details-${name.toLowerCase()}-${viewport.width}.png`,
      fullPage: true,
    });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(viewDetails).toBeFocused();
  }
  await page.setViewportSize({ width: 1440, height: 1100 });
  const after = await observeAction(
    page,
    'settings-health',
    () => page.getByRole('button', { name: 'Check selected', exact: true }).click(),
    t,
    owned.project.id,
  );
  expect(after.checks.every((c) => c.ok)).toBe(true);
  expect((await owned.api(`/issue/${issue.id}?fields=description,issuetype`)).fields).toEqual(
    before.fields,
  );
});

test('AP-05 unified global configuration checks selected spaces and selects across pages', async ({
  page,
  owned,
}, testInfo) => {
  const t = installation('agent-prompts');
  const before = await owned.api(`/project/${owned.project.id}`);
  const calls = [];
  page.on('request', (r) => {
    try {
      const input = r.postDataJSON()?.variables?.input;
      if (input?.extensionId?.includes(t.appId)) calls.push(input.payload?.call?.functionKey);
    } catch {
      /* non app traffic */
    }
  });
  const inventory = await globalConfiguration(page, t);
  expect(inventory.incomplete).toBe(false);
  // Counted from Jira directly: the owned site has fewer than 100 live software spaces.
  const listed = await owned.api('/project/search?typeKey=software&status=live&maxResults=100');
  expect(listed.isLast).toBe(true);
  const companyManaged = listed.values.filter((p) => p.style === 'classic').length;
  const search = page.getByRole('textbox', { name: 'Find a space', exact: true });
  await expect(search).toBeEnabled({ timeout: 60000 });
  await search.fill(owned.project.key);
  await page.getByRole('checkbox', { name: `Select ${owned.project.key}`, exact: true }).click();
  await observeAction(
    page,
    'settings-health',
    () => page.getByRole('button', { name: 'Check selected', exact: true }).click(),
    t,
    owned.project.id,
  );
  await search.fill('');
  const all = page.getByRole('checkbox', { name: 'Select all matching spaces', exact: true });
  await all.click();
  await expect(all).toBeChecked();
  const catalog = await observeAction(
    page,
    'configuration-catalog',
    () => page.getByRole('button', { name: 'Configure selected', exact: true }).click(),
    t,
  );
  expect(catalog.typesAvailable).toBe(true);
  expect('projects' in catalog).toBe(false);
  // Select all covers the company-managed tab only; team-managed spaces are configured apart.
  await expect(
    page.getByRole('heading', {
      name: `Configure ${companyManaged} spaces`,
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(search).toBeEnabled({ timeout: 60000 });
  await search.fill(owned.project.key);
  await page.getByRole('checkbox', { name: `Select ${owned.project.key}`, exact: true }).click();
  await observeAction(
    page,
    'settings-health',
    () => page.getByRole('button', { name: 'Check selected', exact: true }).click(),
    t,
    owned.project.id,
  );
  await details(page, owned.project.key);
  await expect(page.getByRole('heading', { name: 'Configuration', exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath('space-configuration-details.png'),
    fullPage: true,
  });
  expect(
    calls.every((c) =>
      [
        'settings-projects',
        'settings-health',
        'configuration-status',
        'configuration-catalog',
      ].includes(c),
    ),
  ).toBe(true);
  const after = await owned.api(`/project/${owned.project.id}`);
  expect(after.issueTypes).toEqual(before.issueTypes);
  expect(after.description).toEqual(before.description);
});

test('AP-21 a space search and a new type’s name typed fast on a slow page are used whole', async ({
  page,
  owned,
}) => {
  const t = installation('agent-prompts');
  // The names sent with each review, and any call that would start or continue a configuration.
  const reviewed = [];
  const applied = [];
  page.on('request', (request) => {
    let call;
    try {
      const input = request.postDataJSON()?.variables?.input;
      if (input?.extensionId?.includes(t.appId)) call = input.payload?.call;
    } catch {
      return; // Not the app's traffic.
    }
    if (call?.functionKey === 'configuration-preview') reviewed.push(call.payload.name);
    if (/^configuration-(start|advance)$/.test(call?.functionKey)) applied.push(call.functionKey);
  });
  const inventory = await globalConfiguration(page, t);
  const search = page.getByRole('textbox', { name: 'Find a space', exact: true });
  await expect(search).toBeEnabled({ timeout: 60000 });
  // Select all pressed with no pause after the last key selects what the search lists, no more.
  const all = page.getByRole('checkbox', { name: 'Select all matching spaces', exact: true });
  // Pressed in the page itself: Playwright's own click waits until the page has settled.
  await typeFast(page, search, owned.project.name, () =>
    all.evaluate((/** @type {HTMLElement} */ box) => box.click()),
  );
  // The rows are the company-managed spaces the inventory names so, ten to a page.
  const wanted = owned.project.name.toLowerCase();
  const matches = inventory.projects.filter(
    (p) => !p.teamManaged && `${p.key} ${p.name}`.toLowerCase().includes(wanted),
  );
  const rows = page.getByRole('checkbox', { name: /^Select (?!all )/ });
  await expect(rows).toHaveCount(Math.min(matches.length, 10));
  await expect(page.getByText(`${matches.length} selected`, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await expect(all).not.toBeChecked();
  await page.getByRole('checkbox', { name: `Select ${owned.project.key}`, exact: true }).click();
  await page.getByRole('button', { name: 'Configure selected', exact: true }).click();
  await page.getByRole('combobox', { name: 'Prompt work type', exact: true }).click();
  await page.getByRole('option', { name: 'Create a new type', exact: true }).click();
  const field = page.getByRole('textbox', { name: 'New type name', exact: true });
  await expect(field).toHaveValue('');
  const first = 'Acceptance typed name';
  await typeFast(page, field, first);
  // Next, and Back to the field, keep the name.
  await nextStep(page);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(field).toHaveValue(first);
  // Next with no pause after the last key.
  const name = 'Acceptance name typed and sent';
  await typeFast(page, field, name, () =>
    page.getByRole('button', { name: 'Next', exact: true }).click(),
  );
  await expect(
    page.getByRole('heading', { name: 'Add Agent Prompts to screens', exact: true }),
  ).toBeVisible({ timeout: 60000 });
  await reviewStep(page);
  await expect(page.getByText(`${name} (new)`, { exact: true })).toBeVisible();
  expect(new Set(reviewed)).toEqual(new Set([name]));
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(search).toBeEnabled({ timeout: 60000 });
  await expect(search).toHaveValue(owned.project.name);
  // Reviewed only: nothing was applied, and Jira has neither work type.
  expect(applied).toEqual([]);
  const types = (await owned.api('/issuetype')).map((type) => type.name);
  expect(types.filter((type) => [first, name].includes(type))).toEqual([]);
});

test('AP-06 empty prompt save preserves unsaved selection during read-only recovery', async ({
  page,
  owned,
}, testInfo) => {
  const health = await configuration(page, owned);
  const source = await owned.propertyIssue(
    `Empty prompt ${owned.run.state.runId.slice(0, 8)}`,
    'Ordinary prompt instructions.',
    health.state.data.type,
  );
  source.expected.descriptionVariants = [
    source.expected.description,
    null,
    { type: 'doc', version: 1, content: [] },
  ];
  owned.run.persist();
  await owned.api(`/issue/${source.id}`, 'PUT', { fields: { description: null } });
  const target = await owned.issue('Prompt failed-save recovery');
  const sourceIssue = await owned.api(`/issue/${source.id}?fields=summary,description,issuetype`);
  const targetIssue = await owned.api(`/issue/${target.id}?fields=description`);
  const t = installation('agent-prompts');
  const field = await agentPromptsField(owned.api);
  const before = (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
  await expect(async () => {
    const found = await owned.api('/search/jql', 'POST', {
      jql: `project = ${owned.project.id} AND issuetype = ${sourceIssue.fields.issuetype.id} ORDER BY created DESC, key DESC`,
      maxResults: 100,
      fields: ['summary'],
    });
    expect(found.issues.some((i) => i.id === source.id)).toBe(true);
  }).toPass({ timeout: 30000, intervals: [1000, 3000] });
  await page.goto(`${activeTarget().site}/browse/${targetIssue.key}`);
  const readView = fieldReadView(page, field.id);
  const loaded = await observeAction(page, 'load', () => openField(page, readView), t);
  owned.run.state.loadedPromptIds = loaded.prompts.map((p) => p.id);
  owned.run.persist();
  expect(loaded.prompts.map((p) => p.id)).toContain(source.id);
  const combo = editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true });
  await expect(combo).toBeEnabled();
  await observeAction(
    page,
    'search',
    () =>
      editor(page)
        .getByRole('combobox', { name: 'Agent Prompts', exact: true })
        .fill(sourceIssue.key),
    installation('agent-prompts'),
  );
  await combo.press('ArrowDown');
  const selectedLabel = `${sourceIssue.key} — ${source.expected.summary}`;
  await editor(page).getByText(selectedLabel, { exact: true }).click();
  await expect(editor(page).getByText(/Unsaved changes/)).toBeVisible();
  await expect(
    observeAction(
      page,
      'save',
      () => editor(page).getByRole('button', { name: 'Save', exact: true }).click(),
      t,
    ),
  ).rejects.toMatchObject({ category: 'resolver-failed' });
  await expect(
    editor(page).getByText(`${sourceIssue.key}: Prompt instructions must`, { exact: false }),
  ).toBeVisible();
  // A definitive rejection is reconciled by one read: no saved-state recovery is needed.
  await expect(
    editor(page).getByRole('button', { name: 'Check saved state', exact: true }),
  ).toHaveCount(0);
  await expect(editor(page).getByText(selectedLabel, { exact: true })).toBeVisible();
  await expect(editor(page).getByText(/Unsaved changes/)).toBeVisible();
  await expect(editor(page).getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await page.screenshot({
    path: testInfo.outputPath('unsaved-selection-preserved.png'),
    fullPage: true,
  });
  expect((await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields).toEqual(
    before,
  );
  expect((await owned.api(`/issue/${source.id}?fields=description`)).fields.description).toEqual(
    sourceIssue.fields.description,
  );
  await editor(page).getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(editor(page).getByText(selectedLabel, { exact: true })).toHaveCount(0);
  await expect(editor(page).getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  expect((await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields).toEqual(
    before,
  );
});

test('AP-10 an Agent Prompts section deleted in Jira is written again by Sync, and removal clears it', async ({
  page,
  owned,
}) => {
  const t = installation('agent-prompts');
  const health = await configuration(page, owned);
  const source = await owned.propertyIssue(
    `Deleted block ${owned.run.state.runId.slice(0, 8)}`,
    'Instructions copied before the block is deleted.',
    health.state.data.type,
  );
  const target = await owned.issue('Prompt deleted block');
  const sourceIssue = await owned.api(`/issue/${source.id}?fields=summary,issuetype`);
  const field = await agentPromptsField(owned.api);
  await expect(async () => {
    const found = await owned.api('/search/jql', 'POST', {
      jql: `project = ${owned.project.id} AND issuetype = ${sourceIssue.fields.issuetype.id} ORDER BY created DESC, key DESC`,
      maxResults: 100,
      fields: ['summary'],
    });
    expect(found.issues.some((i) => i.id === source.id)).toBe(true);
  }).toPass({ timeout: 30000, intervals: [1000, 3000] });
  const targetIssue = await owned.api(`/issue/${target.id}?fields=description`);
  const original = targetIssue.fields.description;
  const readView = fieldReadView(page, field.id);
  let loaded;
  const open = async () => {
    await page.goto(`${activeTarget().site}/browse/${targetIssue.key}`);
    loaded = await observeAction(page, 'load', () => openField(page, readView), t);
    await expect(
      editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true }),
    ).toBeEnabled();
    return loaded;
  };
  const save = async () => {
    const click = () => editor(page).getByRole('button', { name: 'Save', exact: true }).click();
    // With the space's reload preference on, navigation can discard the resolver body; the Jira
    // assertions after each save are the oracle.
    if (loaded.refreshAfterSave) await saveAndReload(page, click);
    else await observeAction(page, 'save', click, t);
  };
  const sync = async () => {
    const click = () => editor(page).getByRole('button', { name: 'Sync', exact: true }).click();
    if (loaded.refreshAfterSave) await saveAndReload(page, click);
    else await observeAction(page, 'save', click, t);
  };
  await open();
  const combo = editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true });
  await observeAction(page, 'search', () => combo.fill(sourceIssue.key), t);
  await combo.press('ArrowDown');
  await editor(page)
    .getByText(`${sourceIssue.key} — ${source.expected.summary}`, { exact: true })
    .click();
  await save();
  const linked = (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
  expect(linked[field.id]).toEqual([sourceIssue.key]);
  expect(
    linked.description.content.some((n) => n.attrs?.localId === `agent-prompts-${target.id}`),
  ).toBe(true);
  // An editor deletes the whole Agent Prompts section in Jira and adds their own text.
  const deletedDescription = {
    type: 'doc',
    version: 1,
    content: [
      ...linked.description.content.filter(
        (n) => n.attrs?.localId !== `agent-prompts-${target.id}`,
      ),
      { type: 'paragraph', content: [{ type: 'text', text: 'Edited after deleting the block.' }] },
    ],
  };
  target.expected.descriptionVariants = [
    ...(target.expected.descriptionVariants ?? [original]),
    linked.description,
    deletedDescription,
  ];
  owned.run.persist();
  await owned.api(`/issue/${target.id}`, 'PUT', { fields: { description: deletedDescription } });
  const afterEdit = (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;

  // Sync writes the section again from the linked prompt, after the user's text.
  target.expected.descriptionVariants.push(linkedAgain(deletedDescription, linked.description));
  owned.run.persist();
  const reopened = await open();
  await sync();
  const synced = (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
  expect(synced).toEqual({
    description: linkedAgain(deletedDescription, linked.description),
    [field.id]: [sourceIssue.key],
  });

  // Removing the prompt then removes the section and clears the field, keeping the user's text.
  if (reopened.refreshAfterSave) await open();
  await editor(page)
    .getByRole('button', { name: new RegExp(`remove.*${literal(source.expected.summary)}`, 'i') })
    .click();
  target.expected.descriptionVariants.push(afterEdit.description);
  owned.run.persist();
  await save();
  const cleared = (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
  expect(cleared.description).toEqual(afterEdit.description);
  expect(cleared[field.id] ?? []).toEqual([]);
  target.expected.customField = { id: field.id, value: cleared[field.id] };
  owned.run.persist();
});

/** `description` with the app's section from `linked` appended, as Sync writes it when none is left. */
function linkedAgain(description, linked) {
  const own = linked.content.find((n) => n.attrs?.localId?.startsWith('agent-prompts-'));
  return { ...description, content: [...description.content, own] };
}

test("AP-16 an Agent Prompts section copied from another work item is replaced by the app's own on Save", async ({
  page,
  owned,
}) => {
  const t = installation('agent-prompts');
  const health = await configuration(page, owned);
  const source = await owned.propertyIssue(
    `Other section ${owned.run.state.runId.slice(0, 8)}`,
    'Instructions named by a section the field does not track.',
    health.state.data.type,
  );
  const target = await owned.issue('Prompt other section');
  const sourceIssue = await owned.api(`/issue/${source.id}?fields=summary,issuetype,description`);
  const field = await agentPromptsField(owned.api);
  await expect(async () => {
    const found = await owned.api('/search/jql', 'POST', {
      jql: `project = ${owned.project.id} AND issuetype = ${sourceIssue.fields.issuetype.id} ORDER BY created DESC, key DESC`,
      maxResults: 100,
      fields: ['summary'],
    });
    expect(found.issues.some((i) => i.id === source.id)).toBe(true);
  }).toPass({ timeout: 30000, intervals: [1000, 3000] });
  const targetIssue = await owned.api(`/issue/${target.id}?fields=description`);
  const original = targetIssue.fields.description;
  const name = `${sourceIssue.key}: ${source.expected.summary}`;
  const heading = { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: name }] };
  // The section another work item's save left in a copied description.
  const leftover = {
    type: 'expand',
    attrs: { localId: `agent-prompts-${source.id}`, title: 'Agent Prompts' },
    content: [
      heading,
      { type: 'paragraph', content: [{ type: 'text', text: 'Copied from another work item.' }] },
    ],
  };
  const withLeftover = { ...original, content: [...original.content, leftover] };
  // The app's own section, built here from the prompt as Jira returns it.
  const own = {
    type: 'expand',
    attrs: { localId: `agent-prompts-${target.id}`, title: 'Agent Prompts' },
    content: [heading, ...sourceIssue.fields.description.content.map(unstamped)],
  };
  const replaced = { ...original, content: [...original.content, own] };
  target.expected.descriptionVariants = [
    ...(target.expected.descriptionVariants ?? [original]),
    withLeftover,
  ];
  owned.run.persist();
  await owned.api(`/issue/${target.id}`, 'PUT', { fields: { description: withLeftover } });
  const before = (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
  expect(before.description).toEqual(withLeftover);

  await page.goto(`${activeTarget().site}/browse/${targetIssue.key}`);
  const loaded = await observeAction(
    page,
    'load',
    () => openField(page, fieldReadView(page, field.id)),
    t,
  );
  // Nothing is reported or asked about it: the field opens as usual.
  expect(loaded.otherSection).toBeUndefined();
  const combo = editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true });
  await expect(combo).toBeEnabled();
  const save = async () => {
    const click = () => editor(page).getByRole('button', { name: 'Save', exact: true }).click();
    // With the space's reload preference on, navigation can discard the resolver body; the Jira
    // assertions after each save are the oracle.
    if (loaded.refreshAfterSave) await saveAndReload(page, click);
    else await observeAction(page, 'save', click, t);
  };

  // Saving the prompt replaces that section with the app's own, in its place.
  await observeAction(page, 'search', () => combo.fill(sourceIssue.key), t);
  await combo.press('ArrowDown');
  await editor(page)
    .getByText(`${sourceIssue.key} — ${source.expected.summary}`, { exact: true })
    .click();
  target.expected.descriptionVariants.push(replaced);
  owned.run.persist();
  await save();
  const adopted = (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
  expect(adopted[field.id]).toEqual([sourceIssue.key]);
  expect(adopted.description).toEqual(replaced);

  // Removing the prompt then leaves the description as it was before either section.
  if (loaded.refreshAfterSave) {
    await page.goto(`${activeTarget().site}/browse/${targetIssue.key}`);
    await openField(page, fieldReadView(page, field.id));
  }
  await editor(page)
    .getByRole('button', { name: new RegExp(`remove.*${literal(source.expected.summary)}`, 'i') })
    .click();
  target.expected.descriptionVariants.push(original);
  owned.run.persist();
  await save();
  const cleared = (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
  expect(cleared.description).toEqual(original);
  expect(cleared[field.id] ?? []).toEqual([]);
  target.expected.customField = { id: field.id, value: cleared[field.id] };
  owned.run.persist();
});

test("AP-17 a section edited, retitled, duplicated or deleted in Jira is rewritten by Sync, the edit made in Jira's own editor", async ({
  page,
  owned,
}, testInfo) => {
  const t = installation('agent-prompts');
  const health = await configuration(page, owned);
  const run = owned.run.state.runId.slice(0, 8);
  const instructions = `Instructions to edit in Jira ${run}.`;
  const source = await owned.propertyIssue(
    `Edited section ${run}`,
    instructions,
    health.state.data.type,
  );
  // As Jira's editor writes a prompt: a line per paragraph. The fixture's text holds a raw newline,
  // which Jira's editor turns into a space in any paragraph it edits.
  const editorSource = {
    ...source.expected.description,
    content: source.expected.description.content.flatMap((node) =>
      node.content?.length === 1 && node.content[0].text?.includes('\n')
        ? node.content[0].text
            .split('\n')
            .map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] }))
        : [node],
    ),
  };
  source.expected.descriptionVariants = [source.expected.description, editorSource];
  owned.run.persist();
  await owned.api(`/issue/${source.id}`, 'PUT', { fields: { description: editorSource } });
  const target = await owned.issue('Prompt section edited in Jira');
  const sourceIssue = await owned.api(`/issue/${source.id}?fields=summary,issuetype,description`);
  const field = await agentPromptsField(owned.api);
  await expect(async () => {
    const found = await owned.api('/search/jql', 'POST', {
      jql: `project = ${owned.project.id} AND issuetype = ${sourceIssue.fields.issuetype.id} ORDER BY created DESC, key DESC`,
      maxResults: 100,
      fields: ['summary'],
    });
    expect(found.issues.some((i) => i.id === source.id)).toBe(true);
  }).toPass({ timeout: 30000, intervals: [1000, 3000] });
  const targetIssue = await owned.api(`/issue/${target.id}?fields=description`);
  const original = targetIssue.fields.description;
  const ownId = `agent-prompts-${target.id}`;
  const isOwn = (n) => n.type === 'expand' && n.attrs?.localId === ownId;
  // The app's own section, built here from the prompt as Jira returns it.
  const own = {
    type: 'expand',
    attrs: { localId: ownId, title: 'Agent Prompts' },
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: `${sourceIssue.key}: ${source.expected.summary}` }],
      },
      ...sourceIssue.fields.description.content.map(unstamped),
    ],
  };
  const read = async () =>
    (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
  /** A REST write of the Description, journaled first. */
  const write = async (description) => {
    target.expected.descriptionVariants.push(description);
    owned.run.persist();
    await owned.api(`/issue/${target.id}`, 'PUT', { fields: { description } });
    expect((await read()).description).toEqual(description);
  };
  /** Edits the Description in Jira's own editor and saves it there; returns what Jira saved. */
  const jiraEdit = async (label, act, landed) => {
    await page.goto(`${activeTarget().site}/browse/${targetIssue.key}`);
    // Jira's own edit button, reached as a keyboard user does: it shows only on hover, and a click
    // on the read view's text no longer opens the editor. Before the work item view is ready the
    // key opens nothing, and opening the editor saves nothing, so it repeats until the editor shows.
    const content = page.locator('#ak-editor-textarea');
    const edit = page
      .getByRole('region', { name: 'Description section', exact: true })
      .getByRole('button', { name: 'Edit Description, edit', exact: true });
    await expect(async () => {
      await edit.focus();
      await page.keyboard.press('Enter');
      await expect(content).toBeVisible({ timeout: 5000 });
    }).toPass({ timeout: 60000 });
    // The editor opens the section's expand as it was last shown; open it to reach the prompt.
    const prompt = content.getByText(instructions, { exact: false });
    await expect(async () => {
      if (!(await prompt.isVisible()))
        await content.getByRole('button', { name: /expand content/i }).click({ timeout: 5000 });
      await expect(prompt).toBeVisible({ timeout: 5000 });
    }).toPass({ timeout: 30000, intervals: [1000, 3000] });
    await act({ prompt, content });
    // The editor's document is unknown until saved: journal that a save is pending, which no
    // description matches, so an interrupted run stops cleanup for inspection.
    target.expected.descriptionVariants.push({ pendingJiraEditorSave: label });
    owned.run.persist();
    await page.getByRole('button', { name: 'Save', exact: true }).first().click();
    let saved = original;
    await expect(async () => {
      saved = (await read()).description;
      expect(landed(saved)).toBe(true);
    }).toPass({ timeout: 30000, intervals: [1000, 3000] });
    target.expected.descriptionVariants.splice(-1, 1, saved);
    owned.run.persist();
    await testInfo.attach(`jira-editor-${label}`, {
      body: JSON.stringify(saved, null, 1),
      contentType: 'application/json',
    });
    return saved;
  };
  let loaded;
  const open = async () => {
    await page.goto(`${activeTarget().site}/browse/${targetIssue.key}`);
    loaded = await observeAction(
      page,
      'load',
      () => openField(page, fieldReadView(page, field.id)),
      t,
    );
    await expect(
      editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true }),
    ).toBeEnabled();
  };
  const button = (name) => editor(page).getByRole('button', { name, exact: true });
  const save = async (name = 'Save') => {
    // With the space's reload preference on, navigation can discard the resolver body; the Jira
    // assertions after each save are the oracle.
    if (loaded.refreshAfterSave) await saveAndReload(page, () => button(name).click());
    else await observeAction(page, 'save', () => button(name).click(), t);
  };
  /** Sync rewrites the section: `expected` is the whole description it leaves. */
  const synced = async (expected) => {
    target.expected.descriptionVariants.push(expected);
    owned.run.persist();
    await open();
    await save('Sync');
    expect(await read()).toEqual({ description: expected, [field.id]: [sourceIssue.key] });
  };
  const chooseSource = async () => {
    const combo = editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true });
    await observeAction(page, 'search', () => combo.fill(sourceIssue.key), t);
    await combo.press('ArrowDown');
    await editor(page)
      .getByText(`${sourceIssue.key} — ${source.expected.summary}`, { exact: true })
      .click();
  };

  const linked = { ...original, content: [...original.content, own] };
  target.expected.descriptionVariants = [
    ...(target.expected.descriptionVariants ?? [original]),
    linked,
  ];
  target.expected.customField = { id: field.id, value: [sourceIssue.key] };
  owned.run.persist();
  await open();
  await chooseSource();
  await save();
  expect(await read()).toEqual({ description: linked, [field.id]: [sourceIssue.key] });

  // Retitled, or copied with its identifier: Sync removes every copy and writes one section.
  for (const [tampered, expected] of [
    [
      {
        ...linked,
        content: linked.content.map((n) =>
          isOwn(n) ? { ...n, attrs: { ...n.attrs, title: 'Prompts for agents' } } : n,
        ),
      },
      linked,
    ],
    // The one section takes the first copy's place, at the top.
    [
      { ...linked, content: [structuredClone(own), ...linked.content] },
      { ...linked, content: [own, ...original.content] },
    ],
  ]) {
    await write(tampered);
    await synced(expected);
    await write(linked);
  }

  // Jira's editor may give its own ids to nodes it touches, inside the section or out. The app
  // replaces its section and keeps everything outside exactly as Jira saved it.
  const editorIdsOff = (d) => ({
    ...d,
    content: d.content.map((n) =>
      isOwn(n) ? { ...n, content: n.content.map(unstamped) } : unstamped(n),
    ),
  });
  /** What Sync writes over `d`: the app's section in place of its own, or last. */
  const withSection = (d) =>
    d.content.some(isOwn)
      ? { ...d, content: d.content.map((n) => (isOwn(n) ? own : n)) }
      : { ...d, content: [...d.content, own] };

  // Text typed inside the section in Jira's editor: Sync puts the prompt's text back.
  const typing = ` (edited in Jira ${run})`;
  const typed = await jiraEdit(
    'typed',
    async ({ prompt }) => {
      await prompt.click();
      await page.keyboard.press('End');
      await page.keyboard.type(typing);
    },
    (d) => JSON.stringify(d).includes(typing),
  );
  expect(editorIdsOff(typed).content.filter((n) => !isOwn(n))).toEqual(original.content);
  await synced(withSection(typed));
  expect(JSON.stringify(await read())).not.toContain(typing.trim());

  // The section deleted in Jira's editor: Sync writes it again, last.
  const deleted = await jiraEdit(
    'deleted',
    async ({ prompt }) => {
      await prompt.click();
      await page
        .getByTestId('editor-floating-toolbar')
        .getByRole('button', { name: 'Remove', exact: true })
        .click();
    },
    (d) => !d.content.some(isOwn),
  );
  expect(editorIdsOff(deleted)).toEqual(original);
  await synced(withSection(deleted));

  // Removing the prompt removes the section and clears the field.
  await open();
  await editor(page)
    .getByRole('button', { name: new RegExp(`remove.*${literal(source.expected.summary)}`, 'i') })
    .click();
  target.expected.descriptionVariants.push(deleted);
  target.expected.customField = { id: field.id, value: [] };
  owned.run.persist();
  await save();
  const cleared = await read();
  expect(cleared.description).toEqual(deleted);
  expect(cleared[field.id] ?? []).toEqual([]);
});

/** The target's Description after a Save that adds one prompt: its own section, then the prompt. */
function withPrompt(target, key, source) {
  return {
    ...target.expected.description,
    content: [
      ...target.expected.description.content,
      {
        type: 'expand',
        attrs: { localId: `agent-prompts-${target.id}`, title: 'Agent Prompts' },
        content: [
          {
            type: 'heading',
            attrs: { level: 2 },
            content: [{ type: 'text', text: `${key}: ${source.expected.summary}` }],
          },
          ...source.expected.description.content,
        ],
      },
    ],
  };
}

/**
 * Waits until Jira's search finds a prompt, as the field's picker searches for it. The search names
 * the prompt so no page limit can leave it out; in CI the index has taken over 30 s to list one.
 */
async function searchable(owned, type, id) {
  if (!/^[1-9]\d*$/.test(String(id))) throw Error('Invalid work item ID');
  await expect(async () => {
    const found = await owned.api('/search/jql', 'POST', {
      jql: `project = ${owned.project.id} AND issuetype = ${type} AND id = ${id}`,
      fields: ['summary'],
      maxResults: 1,
    });
    expect(found.issues.some((i) => i.id === id)).toBe(true);
  }).toPass({ timeout: 60000, intervals: [1000, 3000] });
}

test('AP-08 opt-in work item reload follows a confirmed save and restores the space preference', async ({
  page,
  owned,
}, testInfo) => {
  const t = installation('agent-prompts');
  await withReloadPreference(page, owned, true, async (initial) => {
    const source = await owned.propertyIssue(
      'Reload preference source',
      'RELOAD-SENTINEL',
      initial.state.data.type,
    );
    const target = await owned.issue('Reload preference target');
    const sourceIssue = await owned.api(`/issue/${source.id}?fields=summary,description`);
    const targetIssue = await owned.api(`/issue/${target.id}?fields=description`);
    const field = await agentPromptsField(owned.api);
    const linked = withPrompt(target, sourceIssue.key, source);
    target.expected.descriptionVariants = [target.expected.description, linked];
    target.expected.customField = { id: field.id, value: [sourceIssue.key] };
    owned.run.persist();
    await searchable(owned, initial.state.data.type, source.id);
    await page.goto(`${activeTarget().site}/browse/${targetIssue.key}`);
    const read = fieldReadView(page, field.id);
    const loaded = await observeAction(page, 'load', () => openField(page, read), t);
    owned.run.state.loadedPromptIds = loaded.prompts.map((p) => p.id);
    owned.run.persist();
    expect(loaded.refreshAfterSave).toBe(true);
    await observeAction(
      page,
      'search',
      () =>
        editor(page)
          .getByRole('combobox', { name: 'Agent Prompts', exact: true })
          .fill(sourceIssue.key),
      installation('agent-prompts'),
    );
    await editor(page)
      .getByRole('combobox', { name: 'Agent Prompts', exact: true })
      .press('ArrowDown');
    await editor(page)
      .getByText(`${sourceIssue.key} — ${source.expected.summary}`, { exact: true })
      .click();
    await saveAndReload(page, () =>
      editor(page).getByRole('button', { name: 'Save', exact: true }).click(),
    );
    const actual = await owned.api(`/issue/${target.id}?fields=description,${field.id}`);
    expect(actual.fields.description).toEqual(linked);
    expect(actual.fields[field.id]).toEqual([sourceIssue.key]);
    await expect(
      editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true }),
    ).toHaveCount(0);
    await expandPrompts(page, 'RELOAD-SENTINEL');
    await page.screenshot({
      path: testInfo.outputPath('automatic-work-item-reload.png'),
      fullPage: true,
    });
    // A second source exercises the user's add-more/remove-after-save sequence.
    const second = await owned.propertyIssue(
      'Second reload source',
      'SECOND-RELOAD-SENTINEL',
      initial.state.data.type,
    );
    const secondIssue = await owned.api(`/issue/${second.id}?fields=summary,description`);
    await searchable(owned, initial.state.data.type, second.id);
    await openField(page, read);
    const picker = editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true });
    await expect(picker).toBeEnabled();
    await observeAction(
      page,
      'search',
      () =>
        editor(page)
          .getByRole('combobox', { name: 'Agent Prompts', exact: true })
          .fill(secondIssue.key),
      installation('agent-prompts'),
    );
    await picker.press('ArrowDown');
    await editor(page)
      .getByText(`${secondIssue.key} — ${second.expected.summary}`, { exact: true })
      .click();
    const two = structuredClone(linked);
    two.content.at(-1).content.push(
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: `${secondIssue.key}: ${second.expected.summary}` }],
      },
      ...second.expected.description.content,
    );
    async function saveExpecting(description, keys) {
      target.expected.descriptionVariants.push(description);
      target.expected.customField = { id: field.id, value: keys };
      owned.run.persist();
      await saveAndReload(page, () =>
        editor(page).getByRole('button', { name: 'Save', exact: true }).click(),
      );
      const saved = await owned.api(`/issue/${target.id}?fields=description,${field.id}`);
      expect(saved.fields.description).toEqual(description);
      expect(saved.fields[field.id]).toEqual(keys);
    }
    await saveExpecting(two, [sourceIssue.key, secondIssue.key]);
    await openField(page, read);
    await expect(picker).toBeEnabled();
    await editor(page)
      .getByRole('button', {
        name: `${sourceIssue.key} — ${source.expected.summary}, remove ${sourceIssue.key} — ${source.expected.summary}`,
        exact: true,
      })
      .click();
    const onlySecond = structuredClone(two);
    onlySecond.content.at(-1).content.splice(0, 2);
    await saveExpecting(onlySecond, [secondIssue.key]);
  });
});

test('AP-18 board side panel: a prompt saved there reloads the board with the panel, the selection and the section', async ({
  page,
  owned,
  jiraRequest,
}, testInfo) => {
  const t = installation('agent-prompts');
  const board = await spaceBoard(jiraRequest, owned.project);
  await withReloadPreference(page, owned, true, async (initial) => {
    const source = await owned.propertyIssue(
      'Side panel source',
      'PANEL-SENTINEL',
      initial.state.data.type,
    );
    const target = await owned.issue('Side panel target');
    const sourceIssue = await owned.api(`/issue/${source.id}?fields=summary`);
    const targetIssue = await owned.api(`/issue/${target.id}?fields=summary`);
    const field = await agentPromptsField(owned.api);
    const linked = withPrompt(target, sourceIssue.key, source);
    target.expected.descriptionVariants = [target.expected.description, linked];
    target.expected.customField = { id: field.id, value: [sourceIssue.key] };
    owned.run.persist();
    await searchable(owned, initial.state.data.type, source.id);
    // The board shows the new work item once Jira has indexed it; open it from its card.
    // By key: another run's leftover card can have the same summary on the same board. Jira's
    // board lists each card as a list item holding its work item's link; cards have no element id.
    const card = page
      .getByRole('listitem')
      .filter({ has: page.locator(`a[href$="/browse/${targetIssue.key}"]`) })
      .getByText(targetIssue.fields.summary, { exact: true });
    await expect(async () => {
      await page.goto(board);
      await expect(card).toBeVisible({ timeout: 10000 });
    }).toPass({ timeout: 60000, intervals: [3000] });
    // A board still settling can drop a click on a card (the
    // URL stayed /boards/187), so click again until the work item opens.
    const panel = new RegExp(`/boards/\\d+\\?(.*&)?selectedIssue=${literal(targetIssue.key)}(&|$)`);
    await expect(async () => {
      if (!panel.test(page.url())) await card.click({ timeout: 10000 });
      await expect(page).toHaveURL(panel, { timeout: 5000 });
    }).toPass({ timeout: 60000, intervals: [2000] });
    // A card opens Jira's modal over the board; its Switch to sidebar (in Jira's newer work item
    // view Switch view, then Sidebar) shows the work item in the board's side panel instead. Jira
    // keeps that choice until the page loads again.
    const toSidebar = page.getByRole('button', { name: 'Switch to sidebar', exact: true });
    const switchView = modals(page).getByRole('button', { name: 'Switch view', exact: true });
    // The side panel: "Jira work item" heads it, or in the newer view it is the region "Panel".
    const sidebar = page
      .getByText('Jira work item', { exact: true })
      .or(page.getByRole('region', { name: 'Panel', exact: true }))
      .first();
    async function inSidebar() {
      await expect(toSidebar.or(switchView).or(sidebar).first()).toBeVisible({ timeout: 30000 });
      const modal = (await toSidebar.isVisible()) || (await switchView.isVisible());
      if (await toSidebar.isVisible()) await toSidebar.click();
      else if (modal) {
        await switchView.click();
        await page.getByRole('menuitem', { name: 'Sidebar', exact: true }).click();
      }
      await expect(sidebar).toBeVisible();
      await expect(modals(page)).toHaveCount(0);
      return modal ? 'modal' : 'sidebar';
    }
    await inSidebar();
    const read = fieldReadView(page, field.id);
    const loaded = await observeAction(page, 'load', () => openField(page, read), t);
    owned.run.state.loadedPromptIds = loaded.prompts.map((p) => p.id);
    owned.run.persist();
    expect(loaded.refreshAfterSave).toBe(true);
    const picker = editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true });
    await observeAction(page, 'search', () => picker.fill(sourceIssue.key), t);
    await picker.press('ArrowDown');
    await editor(page)
      .getByText(`${sourceIssue.key} — ${source.expected.summary}`, { exact: true })
      .click();
    await page.screenshot({ path: testInfo.outputPath('side-panel-picked.png') });
    await saveAndReload(page, () =>
      editor(page).getByRole('button', { name: 'Save', exact: true }).click(),
    );
    const actual = await owned.api(`/issue/${target.id}?fields=description,${field.id}`);
    expect(actual.fields.description).toEqual(linked);
    expect(actual.fields[field.id]).toEqual([sourceIssue.key]);
    // The reload keeps the board with the work item open (Jira reopens it in its modal), and the
    // side panel shows the saved selection and the Description's section.
    await expect(page).toHaveURL(panel);
    testInfo.annotations.push({ type: 'reload-reopens-in', description: await inSidebar() });
    await expect(read).toContainText(sourceIssue.key, { timeout: 30000 });
    await expandPrompts(page, 'PANEL-SENTINEL');
    await page.screenshot({ path: testInfo.outputPath('side-panel-reloaded.png') });
  });
});

test('AP-09 newest prompts, server search and cursor pages preserve draft selections', async ({
  page,
  owned,
  theme,
}, testInfo) => {
  const t = installation('agent-prompts');
  const { type } = (await configuration(page, owned)).state.data;
  const term = `Paging${owned.run.state.runId.replaceAll('-', '')}`;
  const sources = [];
  for (let i = 0; i < 21; i++)
    sources.push(await owned.propertyIssue(`${term} prompt ${i}`, `Instructions ${i}`, type));
  const target = await owned.issue('Prompt search destination');
  const before = await owned.api(`/issue/${target.id}?fields=description`);
  const jql = `project = ${owned.project.id} AND issuetype = ${type} AND summary ~ "${term}*" AND statusCategory != Done ORDER BY created DESC, key DESC`;
  /** @type {Array<{ id: string, key: string, fields: { summary: string } }>} */
  let expected = [];
  await expect(async () => {
    const result = await owned.api('/search/jql', 'POST', {
      jql,
      fields: ['summary'],
      maxResults: 50,
    });
    expect(result.isLast).toBe(true);
    expect(result.issues).toHaveLength(21);
    expected = result.issues;
  }).toPass({ timeout: 60000, intervals: [1000, 3000] });
  // Opened without a search, the field lists the space's ten newest open prompts. A prompt newer
  // than this run's, left by another run, belongs there too: it is reported, not failed on.
  const newest = await owned.api('/search/jql', 'POST', {
    jql: `project = ${owned.project.id} AND issuetype = ${type} AND statusCategory != Done ORDER BY created DESC, key DESC`,
    fields: ['summary'],
    maxResults: 10,
  });
  const ours = new Set(sources.map((s) => s.id));
  const leftovers = newest.issues.filter((p) => !ours.has(p.id)).map((p) => p.key);
  if (leftovers.length)
    testInfo.annotations.push({
      type: 'newer-leftover-prompts',
      description: leftovers.join(', '),
    });
  await page.goto(`${activeTarget().site}/browse/${before.key}`);
  const readView = fieldReadView(page, (await agentPromptsField(owned.api)).id);
  const loaded = await observeAction(page, 'load', () => openField(page, readView), t);
  expect(loaded.prompts.map((p) => p.id)).toEqual(newest.issues.map((p) => p.id));
  const search = editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true });
  const first = await observeAction(page, 'search', () => search.fill(`prompt ${term}`), t);
  expect(first.prompts.map((p) => p.id)).toEqual(expected.slice(0, 10).map((p) => p.id));
  const second = await observeAction(
    page,
    'search',
    () => editor(page).getByRole('button', { name: 'Load more', exact: true }).click(),
    t,
  );
  expect(second.prompts.map((p) => p.id)).toEqual(expected.slice(10, 20).map((p) => p.id));
  const picker = editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true });
  await picker.press('ArrowDown');
  await editor(page)
    .getByText(`${expected[19].key} — ${expected[19].fields.summary}`, { exact: true })
    .click();
  const exact = await observeAction(page, 'search', () => search.fill(expected[20].key), t);
  expect(exact.prompts.map((p) => p.id)).toEqual([expected[20].id]);
  await expect(
    editor(page).getByText(`${expected[19].key} — ${expected[19].fields.summary}`, { exact: true }),
  ).toBeVisible();
  await picker.press('ArrowDown');
  await editor(page)
    .getByText(`${expected[20].key} — ${expected[20].fields.summary}`, { exact: true })
    .click();
  await expect(
    editor(page).getByText('2/5 selected · Unsaved changes', { exact: true }),
  ).toBeVisible();
  await observeAction(page, 'search', () => search.fill(''), t);
  await expect(editor(page).getByRole('button', { name: 'Load more', exact: true })).toHaveCount(0);
  await expect(
    editor(page).getByText(`${expected[19].key} — ${expected[19].fields.summary}`, { exact: true }),
  ).toBeVisible();
  await editor(page).getByRole('button', { name: 'Discard changes', exact: true }).click();
  expect((await owned.api(`/issue/${target.id}?fields=description`)).fields.description).toEqual(
    before.fields.description,
  );
  for (const name of ['Light', 'Dark']) {
    await theme(name);
    await page.goto(`${activeTarget().site}/browse/${before.key}`);
    await observeAction(page, 'load', () => openField(page, readView), t);
    await expect(editor(page).locator('html')).toHaveAttribute(
      'data-color-mode',
      name.toLowerCase(),
    );
    await textContrast(editor(page).locator('label'));
    await picker.press('ArrowDown');
    await picker.press('Enter');
    await expect(
      editor(page).getByText('1/5 selected · Unsaved changes', { exact: true }),
    ).toBeVisible();
    await picker.press('ArrowDown');
    await page.screenshot({
      path: `${activeTarget().runs}/${owned.run.state.runId}-prompt-search-${name.toLowerCase()}.png`,
      fullPage: true,
    });
    await picker.press('Escape');
    await editor(page).getByRole('button', { name: 'Discard changes', exact: true }).click();
  }
});

// The field's display condition keeps it off Jira's Create form: once the form lists Reporter
// (its fields come in one list, Reporter among the last), neither the field's label, its frame
// nor Jira's own label editor is there.
async function expectFieldOff(dialog, t) {
  await expect(dialog.getByText(/^Reporter/).first()).toBeVisible({ timeout: 30000 });
  await expect(dialog.getByText(/^Agent Prompts/)).toHaveCount(0);
  await expect(dialog.locator(`iframe[src*="${t.appId}"][src*="${t.environmentId}"]`)).toHaveCount(
    0,
  );
  await expect(dialog.getByText('Select label', { exact: true })).toHaveCount(0);
}
/**
 * AP-14 in the owned space: Create from the top bar over the space's board makes a Task without
 * the field, then Create over that work item, which shows the field, leaves it out again.
 */
async function createWithoutField({ page, owned, theme, jiraRequest, testInfo }) {
  const t = installation('agent-prompts');
  const key = owned.project.key;
  const task = owned.project.issueTypes.find((x) => !x.subtask && x.name === 'Task');
  expect(task).toBeTruthy();
  const field = await agentPromptsField(owned.api);
  // Both fixture spaces have the field on Task's Create screen (a team-managed layout is also its
  // Create form), so only the field's display condition keeps it off the form.
  const meta = await owned.api(`/issue/createmeta/${owned.project.id}/issuetypes/${task.id}`);
  expect(meta.fields.map((f) => f.fieldId)).toContain(field.id);
  const board = await spaceBoard(jiraRequest, owned.project);

  await dismissOnboarding(page);
  await theme('Dark');
  await page.goto(board);
  const dialog = page.getByRole('dialog', { name: /^Create/ });
  let createMs;
  const created = await owned.browserIssue('Create form without the field', task.id, {
    async fill(summary) {
      await page.getByRole('banner').getByRole('button', { name: 'Create', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: new RegExp(`^Space: .*\\(${literal(key)}\\)$`) }),
      ).toBeVisible({ timeout: 30000 });
      const type = dialog.getByRole('button', { name: 'Type: Task', exact: true });
      if (!(await type.isVisible())) {
        await dialog.getByRole('button', { name: /^Type: / }).click();
        await page.getByRole('menuitem', { name: 'Task', exact: true }).click();
      }
      await expect(type).toBeVisible();
      await dialog.getByRole('textbox', { name: 'Summary', exact: true }).fill(summary);
      await expectFieldOff(dialog, t);
      await page.screenshot({
        path: `${activeTarget().runs}/${owned.run.state.runId}-create-form.png`,
      });
    },
    async submit() {
      const started = Date.now();
      await dialog.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 30000 });
      createMs = Date.now() - started;
    },
  });
  // Recorded, not asserted: how long Create takes is Jira's performance, not the app's. That no
  // app field is on the form is checked above.
  testInfo.annotations.push({ type: 'create-ms', description: String(createMs) });
  // browserIssue returned after Jira's Create outcome flag, which the page guard fails on if it
  // is "Created <type> with exceptions": a field that Jira couldn't save after the create.
  const x = await owned.api(`/issue/${created.id}?fields=issuetype,${field.id}`);
  expect(x.fields.issuetype.id).toBe(task.id);
  expect(x.fields[field.id] ?? null).toBeNull();

  // Create opened over a work item that shows the field leaves it out too. Closed unsaved.
  await page.goto(`${activeTarget().site}/browse/${x.key}`);
  // Development labels the field "Agent Prompts" with a DEV badge.
  await expect(page.getByText(/^Agent Prompts/).first()).toBeVisible({ timeout: 30000 });
  await page.getByRole('banner').getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Summary', exact: true })).toBeVisible({
    timeout: 30000,
  });
  await expectFieldOff(dialog, t);
  await dialog
    .getByRole('button', { name: /^Close/ })
    .first()
    .click();
  const discard = page.getByRole('button', { name: 'Discard', exact: true });
  if (await discard.isVisible().catch(() => false)) await discard.click();
  await expect(dialog).toBeHidden();
}
/** Waits until Jira's search lists each prompt, so the field's server search can find it. */
async function indexed(owned, typeId, ids) {
  await expect(async () => {
    const found = await owned.api('/search/jql', 'POST', {
      jql: `project = ${owned.project.id} AND issuetype = ${typeId} ORDER BY created DESC, key DESC`,
      maxResults: 100,
      fields: ['summary'],
    });
    for (const id of ids) expect(found.issues.some((i) => i.id === id)).toBe(true);
  }).toPass({ timeout: 30000, intervals: [1000, 3000] });
}
/** The app's own section for one prompt, built here from the prompt as Jira returns it. */
function ownSection(targetId, prompt) {
  return {
    type: 'expand',
    attrs: { localId: `agent-prompts-${targetId}`, title: 'Agent Prompts' },
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: `${prompt.key}: ${prompt.fields.summary}` }],
      },
      ...prompt.fields.description.content.map(unstamped),
    ],
  };
}
/** Opens the field on a work item and returns the app's load reply. */
async function openOn(page, key, fieldId) {
  await page.goto(`${activeTarget().site}/browse/${key}`);
  return observeAction(
    page,
    'load',
    () => openField(page, fieldReadView(page, fieldId)),
    installation('agent-prompts'),
  );
}
async function choose(page, prompt) {
  const combo = editor(page).getByRole('combobox', { name: 'Agent Prompts', exact: true });
  await expect(combo).toBeEnabled();
  await observeAction(page, 'search', () => combo.fill(prompt.key), installation('agent-prompts'));
  await combo.press('ArrowDown');
  await editor(page).getByText(`${prompt.key} — ${prompt.fields.summary}`, { exact: true }).click();
}
/** Presses Save and waits for its reply; the Jira reads after it are the oracle. */
async function confirmedSave(page, loaded) {
  const click = () => editor(page).getByRole('button', { name: 'Save', exact: true }).click();
  // With the space's reload preference on, navigation can discard the resolver body.
  if (loaded.refreshAfterSave) await saveAndReload(page, click);
  else await observeAction(page, 'save', click, installation('agent-prompts'));
}
const historyLength = async (owned, id) =>
  (await owned.api(`/issue/${id}/changelog?maxResults=100`)).total;

test('AP-19 a Description edit made while the field is open is kept, and a second tab saving after the first changes nothing', async ({
  page,
  owned,
}) => {
  const health = await configuration(page, owned);
  const type = health.state.data.type;
  const run = owned.run.state.runId.slice(0, 8);
  const first = await owned.propertyIssue(`First tab ${run}`, 'Saved from the first tab.', type);
  const second = await owned.propertyIssue(`Second tab ${run}`, 'Chosen in the second tab.', type);
  const target = await owned.issue('Prompt from two tabs');
  const field = await agentPromptsField(owned.api);
  const read = (id) => owned.api(`/issue/${id}?fields=summary,description`);
  const [firstPrompt, secondPrompt, targetIssue] = await Promise.all(
    [first, second, target].map((entry) => read(entry.id)),
  );
  await indexed(owned, type, [first.id, second.id]);

  // Both tabs open the field before either saves.
  const other = await page.context().newPage();
  try {
    const loaded = await openOn(page, targetIssue.key, field.id);
    const loadedOther = await openOn(other, targetIssue.key, field.id);
    expect(loadedOther.revision).toBe(loaded.revision);

    // The Description changes through Jira while both fields are open.
    const original = targetIssue.fields.description;
    const typed = {
      ...original,
      content: [
        ...original.content,
        { type: 'paragraph', content: [{ type: 'text', text: 'Typed while the field was open.' }] },
      ],
    };
    target.expected.descriptionVariants = [original, typed];
    owned.run.persist();
    await owned.api(`/issue/${target.id}`, 'PUT', { fields: { description: typed } });
    const edited = (await read(target.id)).fields.description;
    expect(edited).toEqual(typed);

    // The first tab's Save keeps that edit and adds the section after it.
    await choose(page, firstPrompt);
    const saved = { ...edited, content: [...edited.content, ownSection(target.id, firstPrompt)] };
    target.expected.descriptionVariants.push(saved);
    target.expected.customField = { id: field.id, value: [firstPrompt.key] };
    owned.run.persist();
    await confirmedSave(page, loaded);
    const after = (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
    expect(after.description).toEqual(saved);
    expect(after[field.id]).toEqual([firstPrompt.key]);
    const history = await historyLength(owned, target.id);

    // The second tab chose from what it loaded before that save: its Save is refused and
    // nothing in Jira changes.
    await choose(other, secondPrompt);
    await editor(other).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      editor(other).getByText('The work item changed. Review your selection and save again.', {
        exact: true,
      }),
    ).toBeVisible({ timeout: 30000 });
    expect((await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields).toEqual(
      after,
    );
    expect(await historyLength(owned, target.id)).toBe(history);
  } finally {
    await other.close();
  }
});

test('AP-20 Jira refuses a sixth key, an over-long prompt stops Save, and Save replaces keys set outside the app', async ({
  page,
  owned,
}) => {
  const health = await configuration(page, owned);
  const type = health.state.data.type;
  const run = owned.run.state.runId.slice(0, 8);
  // propertyIssue writes `${body}\nSynthetic ${marker}` as one text node: size the body so the
  // prompt holds exactly 4,001 characters, one over the app's limit.
  const marker = markers.runMarker(owned.run.state.runId, owned.run.state.resources.length);
  const suffix = Array.from(`\nSynthetic ${marker}`).length;
  const long = await owned.propertyIssue(`Over-long ${run}`, 'L'.repeat(4001 - suffix), type);
  const short = await owned.propertyIssue(`Within limits ${run}`, 'Short instructions.', type);
  const target = await owned.issue('Prompt limits');
  const field = await agentPromptsField(owned.api);
  const read = (id) => owned.api(`/issue/${id}?fields=summary,description`);
  const [longPrompt, shortPrompt, targetIssue] = await Promise.all(
    [long, short, target].map((entry) => read(entry.id)),
  );
  const characters = (node) =>
    node.type === 'text'
      ? Array.from(node.text).length
      : (node.content ?? []).reduce((sum, child) => sum + characters(child), 0);
  expect(characters(longPrompt.fields.description)).toBe(4001);
  await indexed(owned, type, [long.id, short.id]);
  const fields = async () =>
    (await owned.api(`/issue/${target.id}?fields=description,${field.id}`)).fields;
  const original = targetIssue.fields.description;

  // Through Jira's own editors or REST the field takes five values the app never wrote, which
  // needn't be prompts; the manifest's validation refuses a sixth.
  const five = ['1', '2', '3', '4', '5'].map((n) => `ZZFAKE-${n}`);
  target.expected.customField = { id: field.id, value: five };
  owned.run.persist();
  await owned.api(`/issue/${target.id}`, 'PUT', { fields: { [field.id]: five } });
  expect((await fields())[field.id]).toEqual(five);
  target.expected.customField = { id: field.id, value: [...five, 'ZZFAKE-6'] };
  owned.run.persist();
  await expect(
    owned.api(`/issue/${target.id}`, 'PUT', { fields: { [field.id]: [...five, 'ZZFAKE-6'] } }),
  ).rejects.toThrow(/HTTP 400/);
  target.expected.customField = { id: field.id, value: five };
  owned.run.persist();
  expect(await fields()).toEqual({ description: original, [field.id]: five });

  // The field opens on what the app saved (nothing), not on those values.
  const loaded = await openOn(page, targetIssue.key, field.id);
  expect(loaded.ids).toEqual([]);
  await expect(editor(page).getByText(/^0\/5 selected/)).toBeVisible();

  // Saving the over-long prompt is refused by name, and Jira is unchanged.
  const history = await historyLength(owned, target.id);
  await choose(page, longPrompt);
  await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    editor(page).getByText(
      `${longPrompt.key}: Prompt instructions must contain 1–4000 text characters.`,
      { exact: true },
    ),
  ).toBeVisible({ timeout: 30000 });
  expect(await fields()).toEqual({ description: original, [field.id]: five });
  expect(await historyLength(owned, target.id)).toBe(history);

  // A prompt within the limits saves, replacing the values set outside the app.
  await editor(page)
    .getByRole('button', { name: new RegExp(`remove ${literal(longPrompt.key)} —`, 'i') })
    .click();
  await choose(page, shortPrompt);
  const saved = { ...original, content: [...original.content, ownSection(target.id, shortPrompt)] };
  target.expected.descriptionVariants = [original, saved];
  target.expected.customField = { id: field.id, value: [shortPrompt.key] };
  owned.run.persist();
  await confirmedSave(page, loaded);
  expect(await fields()).toEqual({ description: saved, [field.id]: [shortPrompt.key] });
});

test('AP-14 Create form from the board in a company-managed space: the field stays off it, and the work item is created empty', async ({
  page,
  owned,
  theme,
  jiraRequest,
}, testInfo) => {
  await createWithoutField({ page, owned, theme, jiraRequest, testInfo });
});
test.describe('team-managed space', () => {
  test.use({ fixtureProfile: teamManagedFixture });
  test('AP-12 team-managed space: field placement, own prompt type, Save and Sync, setup removal', async ({
    page,
    owned,
  }, testInfo) => {
    const t = installation('agent-prompts');
    const key = owned.project.key;
    const jira = () => jiraConfiguration(owned.api, owned.project.id);
    const before = await jira();
    const prompt = before.types.find(([, name]) => name === 'Prompt')?.[0];
    expect(prompt).toBeTruthy();
    let health = await configuration(page, owned, true);
    expect(health.project.teamManaged).toBe(true);
    // An interrupted earlier run may have left the space set up: removing it is reported.
    if (health.state.data.type) {
      testInfo.annotations.push({
        type: 'leftover-setup-removed',
        description: `${key} was set up with work type ${health.state.data.type}`,
      });
      await removeSetup(page, t, key);
      health = await configuration(page, owned, true);
    }
    // The site has both kinds, so the space is listed on the team-managed tab with its layouts.
    await expect(page.getByRole('tab', { name: /^Team-managed \(\d+\)$/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(
      page
        .getByRole('row')
        .filter({ has: page.getByRole('checkbox', { name: `Select ${key}`, exact: true }) })
        .getByText('Task', { exact: true }),
    ).toBeVisible();
    // The prepared space has the field on the Task layout only.
    expect(health.layouts.filter((l) => l.present).map((l) => l.name)).toEqual(['Task']);

    await details(page, key);
    const dialog = modals(page);
    await expect(dialog.getByText('Agent Prompts on layouts', { exact: true })).toBeVisible();
    await expect(
      dialog.getByRole('link', { name: 'Work type settings', exact: true }),
    ).toHaveAttribute(
      'href',
      `${activeTarget().site}/jira/software/projects/${key}/settings/issuetypes`,
    );
    await configureOwnType(page, t, { key, type: prompt, name: 'Prompt' });
    health = await configuration(page, owned, true);
    expect(health.state.data.type).toBe(prompt);
    expect(health.checks.every((c) => c.ok)).toBe(true);

    // Picking, Save, retiring the prompt and Sync work as in a company-managed space.
    await snapshotJourney({ page, owned, blank: false, retire: true, testInfo });

    await configuration(page, owned, true);
    await removeSetup(page, t, key);
    health = await configuration(page, owned, true);
    expect(health.state.data.type).toBeUndefined();
    expect(health.state.data.previousTypes).toContain(prompt);
    expect(await jira()).toEqual(before);
  });
  test('AP-14 Create form from the board in a team-managed space: the field stays off it, and the work item is created empty', async ({
    page,
    owned,
    theme,
    jiraRequest,
  }, testInfo) => {
    await createWithoutField({ page, owned, theme, jiraRequest, testInfo });
  });
});
