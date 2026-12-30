import './support/typescript-loader.mjs';
import { readSpaces } from '../src/space-reads.ts';
import { finished } from '../src/batch-status.ts';
import * as spaceStatus from '../src/space-status.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { hookHost, hostField, load, standIns, view } from './support/ui-harness.mjs';
function fixture(
  failInventory = false,
  progress = null,
  ownRuns = [],
  beforeHealth,
  props,
  team = [],
) {
  const calls = [];
  const projects = Array.from({ length: 100 }, (_, i) => ({
    id: String(i + 1),
    key: `PR${i + 1}`,
    name: `Project ${i + 1}`,
    teamManaged: team.includes(String(i + 1)),
  }));
  const call = async (name, p) => {
    calls.push({ name, p });
    if (name === 'settings-projects') {
      if (failInventory)
        throw failInventory instanceof Error ? failInventory : Error('Inventory unavailable');
      return { projects, incomplete: false };
    }
    if (name === 'configuration-status') {
      if (progress instanceof Error) throw progress;
      return progress;
    }
    assert.equal(name, 'settings-health');
    if (beforeHealth) await beforeHealth(p);
    if (p.projectId === '2') throw Error('Access denied');
    return {
      project: projects.find((x) => x.id === p.projectId),
      state: { revision: 1, data: p.projectId === '3' ? {} : { type: '7' } },
      types: [{ id: '7', name: 'Prompt' }],
      checks: [{ ok: p.projectId !== '4', label: 'Type', detail: 'Available' }],
    };
  };
  return render(call, calls, props ?? (failInventory ? { projectId: '1' } : {}), ownRuns);
}
/** Mounts the space configuration view over `call`, recording calls in `calls`. The page holds the
 * one-time keys of the runs named in `ownRuns`, as if it had started them. */
function render(call, calls, props, ownRuns = []) {
  const hooks = hookHost();
  const { HealthProjects } = load('health-ui.tsx', {
    react: hooks.react,
    './space-reads': { readSpaces },
    './batch-status': { finished },
    './space-status': spaceStatus,
    './settings-ui': { Settings: 'Settings' },
    './configuration-dialog': { ConfigurationDialog: 'ConfigurationDialog' },
    './run-keys': { runKeys: { get: (id) => (ownRuns.includes(id) ? 'key' : undefined) } },
    '@forge/react': {
      xcss: (v) => v,
      ...standIns(
        'SectionMessage',
        'Modal',
        'ModalHeader',
        'ModalTitle',
        'ModalBody',
        'ModalFooter',
        'Button',
        'LoadingButton',
        'Box',
        'Label',
        'Checkbox',
        'DynamicTable',
        'Heading',
        'Inline',
        'Lozenge',
        'Spinner',
        'Stack',
        'Tab',
        'TabList',
        'TabPanel',
        'Tabs',
        'Text',
        'Textfield',
      ),
    },
    './client': { call },
  });
  const v = view(hooks, () => HealthProjects(props));
  return {
    ...v,
    calls,
    check(label, value) {
      // UI Kit associates a Label with its control through labelFor ↔ id (both host-prefixed).
      const id = v.nodes('Label').find((l) => l.props.children[0] === label)?.props.labelFor;
      const c = v.nodes('Checkbox').find((box) => box.props.id === id);
      assert.equal(c?.props['aria-labelledby'], undefined);
      assert.ok(c);
      c.props.onChange({ target: { checked: value } });
      v.render();
    },
    search(value) {
      v.nodes('Textfield')[0].props.onChange({ target: { value } });
      v.render();
    },
  };
}
test('opening 100 spaces makes no health calls; checks only explicitly selected spaces', async () => {
  const f = fixture();
  await f.mount();
  assert.deepEqual(
    f.calls.map((c) => c.name),
    ['settings-projects', 'configuration-status'],
  );
  assert.equal(f.nodes('DynamicTable')[0].props.rows.length, 100);
  assert.equal(f.button('Check selected').props.isDisabled, true);
  assert.ok(f.nodes('Lozenge').every((n) => n.props.children[0] === 'Not checked'));
  for (const id of ['1', '2', '3', '4']) f.check(`Select PR${id}`, true);
  assert.equal(f.calls.length, 2, 'selection alone never reads health');
  await f.click('Check selected');
  assert.deepEqual(
    f.calls
      .filter((c) => c.name === 'settings-health')
      .map((c) => c.p.projectId)
      .sort(),
    ['1', '2', '3', '4'],
  );
  assert.deepEqual(
    f
      .nodes('Lozenge')
      .slice(0, 3)
      .map((n) => n.props.children[0]),
    ['Needs attention', 'Check failed', 'Not configured'],
  );
  assert.equal(f.nodes('Lozenge').filter((n) => n.props.children[0] === 'Not checked').length, 96);
  await f.click('Clear selection');
  f.check('Select PR2', true);
  await f.click('Check selected');
  assert.equal(f.calls.filter((c) => c.name === 'settings-health').length, 5);
  assert.equal(
    f.nodes('Lozenge').filter((n) => n.props.children[0] === 'Healthy').length,
    1,
    'other checked results remain cached',
  );
});

test('select all uses all filtered rows across pages, clears on search and sends exact selection to configuration', async () => {
  const f = fixture();
  await f.mount();
  f.check('Select all matching spaces', true);
  await f.click('Configure selected');
  assert.equal(f.nodes('ConfigurationDialog')[0].props.projects.length, 100);
  await f.nodes('ConfigurationDialog')[0].props.onClose();
  await f.settle();
  f.search('PR1');
  assert.equal(f.button('Configure selected').props.isDisabled, true);
  f.check('Select all matching spaces', true);
  await f.click('Configure selected');
  assert.equal(f.nodes('ConfigurationDialog')[0].props.projects.length, 12);
});
test('a selection made before the last search key or filter is rendered holds only spaces the list shows', async () => {
  const box = (f, label) => {
    const id = f.nodes('Label').find((l) => l.props.children[0] === label).props.labelFor;
    return f.nodes('Checkbox').find((c) => c.props.id === id).props.onChange;
  };
  const chosen = async (f) => {
    await f.click('Configure selected');
    return f.nodes('ConfigurationDialog')[0]?.props.projects.map((p) => p.key);
  };
  const on = { target: { checked: true } };

  const all = await searched('Select all matching spaces');
  assert.match(all.text(), /12 selected/);
  assert.deepEqual(await chosen(all), [
    'PR1',
    ...Array.from({ length: 10 }, (_, i) => `PR${i + 10}`),
    'PR100',
  ]);
  const hidden = await searched('Select PR2');
  assert.match(hidden.text(), /0 selected/);
  const listed = await searched('Select PR12');
  assert.deepEqual(await chosen(listed), ['PR12']);

  // A filter is the same: only PR1 is healthy once PR1 to PR4 are checked.
  const f = fixture();
  await f.mount();
  for (const id of ['1', '2', '3', '4']) f.check(`Select PR${id}`, true);
  await f.click('Check selected');
  const late = box(f, 'Select all matching spaces');
  f.button('Healthy (1)').props.onClick();
  late(on);
  f.render();
  assert.match(f.text(), /1 selected/);

  /** Selects through the box shown before the search PR1 reached the page. */
  async function searched(label) {
    const v = fixture();
    await v.mount();
    const early = box(v, label);
    v.nodes('Textfield')[0].props.onChange({ target: { value: 'PR1' } });
    early(on);
    v.render();
    return v;
  }
});
test('two row boxes checked before the first is rendered are both selected', async () => {
  const f = fixture();
  await f.mount();
  const boxes = ['1', '2'].map(
    (id) => f.nodes('Checkbox').find((c) => c.props.id === `select-${id}`).props.onChange,
  );
  for (const press of boxes) press({ target: { checked: true } });
  f.render();
  assert.match(f.text(), /2 selected/);
});
test('Check and Configure selected use the selection as it is, not as last rendered', async () => {
  const f = fixture();
  await f.mount();
  f.check('Select PR1', true);
  const early = ['Check selected', 'Configure selected'].map((b) => f.button(b).props.onClick);
  // Emptied by a search whose render hasn't reached the page: neither button has anything to do.
  f.nodes('Textfield')[0].props.onChange({ target: { value: 'PR9' } });
  for (const press of early) press();
  await f.settle();
  assert.equal(f.calls.filter((c) => c.name === 'settings-health').length, 0);
  assert.equal(f.nodes('ConfigurationDialog').length, 0);
  // A box checked just before the press is included.
  f.check('Select PR9', true);
  const press = f.button('Check selected').props.onClick;
  const box = f.nodes('Checkbox').find((c) => c.props.id === 'select-91');
  box.props.onChange({ target: { checked: true } });
  press();
  await f.settle();
  assert.deepEqual(
    f.calls.filter((c) => c.name === 'settings-health').map((c) => c.p.projectId),
    ['9', '91'],
  );
});
test('a selection made just after the other tab is pressed holds that tab’s spaces', async () => {
  const f = fixture(false, null, [], undefined, undefined, ['10', '11']);
  await f.mount();
  const all = f.nodes('Checkbox').find((c) => c.props.id === 'select-all').props.onChange;
  const configure = f.button('Configure selected').props.onClick;
  const health = f.button('Check selected').props.onClick;
  f.nodes('Tabs')[0].props.onChange(1);
  all({ target: { checked: true } });
  health();
  await f.settle();
  assert.match(f.text(), /2 selected/);
  assert.deepEqual(
    f.calls.filter((c) => c.name === 'settings-health').map((c) => c.p.projectId),
    ['10', '11'],
  );
  configure();
  await f.settle();
  assert.deepEqual(
    f.nodes('ConfigurationDialog')[0]?.props.projects.map((p) => p.id),
    ['10', '11'],
  );
});
test('the other tab pressed just after Check selected reports no space as taken out', async () => {
  const f = fixture(false, null, [], undefined, undefined, ['10', '11']);
  await f.mount();
  f.nodes('Tabs')[0].props.onChange(1);
  await f.settle();
  f.nodes('Checkbox')
    .find((c) => c.props.id === 'select-all')
    .props.onChange({ target: { checked: true } });
  await f.settle();
  const other = f.nodes('Tabs')[0].props.onChange;
  f.button('Check selected').props.onClick();
  other(0);
  await f.settle();
  assert.match(f.text(), /Last checked 2 selected spaces at/);
  assert.doesNotMatch(f.text(), /taken out of the selection/);
});
test('a space search typed faster than the page renders is shown whole, and lists its matches', async () => {
  const f = fixture(false, null, [], undefined, undefined, ['10', '11']);
  await f.mount();
  const field = hostField(f, 'project-search');
  const listed = () => f.nodes('DynamicTable')[0].props.rows.map((row) => row.key);
  assert.equal(field.shown(), '');
  field.type('project 1');
  assert.equal(field.shown(), 'project 1');
  assert.deepEqual(listed(), ['1', '100', '12', '13', '14', '15', '16', '17', '18', '19']);
  // A filter, the other kind's tab, a check and a closed dialog leave the text and its matches.
  await f.click('Not checked (98)');
  assert.equal(field.shown(), 'project 1');
  await f.click('Show team-managed');
  assert.equal(field.shown(), 'project 1');
  assert.deepEqual(listed(), ['10', '11']);
  field.type('1');
  assert.equal(field.shown(), 'project 11');
  assert.deepEqual(listed(), ['11']);
  f.check('Select PR11', true);
  await f.click('Configure selected');
  f.nodes('ConfigurationDialog')[0].props.onClose(true);
  await f.settle();
  assert.equal(field.shown(), 'project 11');
  assert.deepEqual(listed(), ['11']);
});
test('opening a space reuses scan data and returning preserves the filtered list', async () => {
  const f = fixture();
  await f.mount();
  f.search('PR10');
  f.check('Select PR10', true);
  await f.click('Check selected');
  const before = f.calls.length;
  await f.click('View details');
  assert.equal(f.nodes('Settings')[0].props.initialHealth.project.id, '10');
  assert.equal(f.calls.length, before);
  assert.equal(f.nodes('Modal').length, 1);
  assert.equal(f.nodes('DynamicTable')[0].props.rows.length, 2);
  await f.click('Close');
  assert.equal(f.nodes('Modal').length, 0);
  assert.equal(f.nodes('DynamicTable')[0].props.rows.length, 2);
});

test('exact-space recovery stays available when space inventory fails', async () => {
  const f = fixture(true);
  await f.mount();
  assert.equal(f.calls.filter((c) => c.name === 'settings-health').length, 0);
  f.check('Select 1', true);
  await f.click('Check selected');
  await f.click('View details');
  assert.equal(f.nodes('Settings')[0].props.projectId, '1');
  assert.equal(f.nodes('Settings')[0].props.initialHealth.state.data.type, '7');
  assert.ok(f.calls.some((c) => c.name === 'settings-health' && c.p.projectId === '1'));
});

test('closing configuration invalidates health without triggering any new checks', async () => {
  const f = fixture();
  await f.mount();
  f.search('PR10');
  f.check('Select PR10', true);
  await f.click('Check selected');
  await f.click('View details');
  const settings = f.nodes('Settings')[0];
  settings.props.configurationAction.props.onClick();
  await f.settle();
  assert.equal(f.nodes('Modal').length, 0);
  assert.equal(f.nodes('ConfigurationDialog').length, 1);
  assert.equal(f.nodes('ConfigurationDialog')[0].props.projects[0].id, '10');
  // The dialog names spaces from the inventory this view loaded; it does not read it again.
  assert.equal(f.nodes('ConfigurationDialog')[0].props.inventory.projects.length, 100);
  assert.equal(f.nodes('ConfigurationDialog')[0].props.inventory.incomplete, false);
  await f.nodes('ConfigurationDialog')[0].props.onClose(true);
  await f.settle();
  assert.equal(f.nodes('ConfigurationDialog').length, 0);
  assert.equal(f.nodes('Modal').length, 0);
  assert.equal(f.nodes('DynamicTable')[0].props.rows.length, 2);
  assert.ok(f.nodes('Lozenge').every((n) => n.props.children[0] === 'Not checked'));
  assert.equal(f.calls.filter((c) => c.name === 'settings-health').length, 1);
});

test('refresh after a preference save keeps the details editor mounted by space', async () => {
  const f = fixture();
  await f.mount();
  f.search('PR10');
  f.check('Select PR10', true);
  await f.click('Check selected');
  await f.click('View details');
  const settings = f.nodes('Settings')[0];
  const before = f.calls.length;
  const updatedHealth = {
    ...settings.props.initialHealth,
    state: { revision: 2, data: { type: '7', refreshAfterSave: true } },
  };
  const update = settings.props.onUpdated(updatedHealth);
  await f.settle();
  assert.equal(f.nodes('Settings')[0].props.key, settings.props.key);
  await update;
  await f.settle();
  assert.equal(f.calls.length, before);
  assert.equal(f.nodes('Settings')[0].props.initialHealth.state.revision, 2);
  assert.equal(f.nodes('Settings')[0].props.key, settings.props.key);
});

test('Check selected includes matching rows across pagination but never unselected spaces', async () => {
  const f = fixture();
  await f.mount();
  f.search('PR1');
  f.check('Select all matching spaces', true);
  await f.click('Check selected');
  const checked = f.calls.filter((c) => c.name === 'settings-health').map((c) => c.p.projectId);
  assert.equal(checked.length, 12);
  assert.ok(checked.every((id) => id.startsWith('1')));
});

test('unchecked details checks only the opened space and reuses its result on reopening', async () => {
  const f = fixture();
  await f.mount();
  f.search('PR10');
  await f.click('View details');
  assert.deepEqual(
    f.calls.filter((c) => c.name === 'settings-health').map((c) => c.p.projectId),
    ['10'],
  );
  assert.equal(f.nodes('Settings')[0].props.initialHealth.project.id, '10');
  assert.equal(f.nodes('ConfigurationDialog').length, 0);
  await f.click('Close');
  await f.click('View details');
  assert.equal(f.calls.filter((c) => c.name === 'settings-health').length, 1);
});

test('details remains available for an unconfigured space and a failed check can be retried', async () => {
  const f = fixture();
  await f.mount();
  f.search('PR3');
  await f.click('View details');
  assert.equal(f.nodes('Settings')[0].props.initialHealth.state.data.type, undefined);
  assert.equal(f.nodes('ConfigurationDialog').length, 0);
  await f.click('Close');
  f.search('PR2');
  await f.click('View details');
  assert.equal(f.nodes('Settings').length, 0);
  assert.ok(f.nodes('Text').some((n) => n.props.children[0] === 'Access denied'));
  await f.click('Close');
  await f.click('View details');
  assert.equal(
    f.calls.filter((c) => c.name === 'settings-health' && c.p.projectId === '2').length,
    2,
  );
});

test('Configure checks only selected spaces and cancelling preserves selection and cached health', async () => {
  const f = fixture();
  await f.mount();
  f.search('PR10');
  f.check('Select PR10', true);
  await f.click('Configure selected');
  assert.deepEqual(
    f.calls.filter((c) => c.name === 'settings-health').map((c) => c.p.projectId),
    ['10'],
  );
  // The button that opened the dialog stays focusable, so the dialog returns focus to it.
  assert.ok(!f.button('Configure selected').props.isDisabled);
  assert.ok(!f.button('Configure selected').props.isLoading);
  assert.equal(f.button('Check selected').props.isDisabled, true);
  const before = f.calls.length;
  await f.nodes('ConfigurationDialog')[0].props.onClose(false);
  await f.settle();
  assert.equal(f.calls.length, before);
  assert.ok(f.nodes('Lozenge').some((n) => n.props.children[0] === 'Healthy'));
  assert.equal(f.button('Configure selected').props.isDisabled, false);
  await f.click('View details');
  assert.equal(f.calls.length, before);
});

test('a released run stays quiet and an unresolved outcome remains visible', async () => {
  const record = { revision: 2, data: { id: 'old', status: 'stopped' } };
  const old = fixture(false, record);
  await old.mount();
  assert.equal(old.nodes('SectionMessage').length, 0);
  const pending = fixture(false, { ...record, data: { ...record.data, inspectProject: '1' } });
  await pending.mount();
  assert.equal(pending.nodes('SectionMessage')[0].props.title, 'Space needs an outcome check');
});

test('Configure reuses completed health checks and reads only unchecked or failed spaces', async () => {
  const f = fixture();
  await f.mount();
  for (const id of ['1', '2', '3', '4']) f.check(`Select PR${id}`, true);
  await f.click('Check selected');
  f.check('Select PR5', true);
  const before = f.calls.length;
  await f.click('Configure selected');
  assert.deepEqual(
    f.calls
      .slice(before)
      .filter((c) => c.name === 'settings-health')
      .map((c) => c.p.projectId)
      .sort(),
    ['2', '5'],
  );
  assert.equal(f.nodes('ConfigurationDialog')[0].props.projects.length, 5);
  f.nodes('ConfigurationDialog')[0].props.onClose(false);
  f.render();
  await f.click('Check selected');
  assert.equal(
    f.calls.filter((c) => c.name === 'settings-health').length,
    11,
    'explicit Check selected still refreshes every selected result',
  );
});

test('status check shows a spinner while pending and removes it on completion', async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const f = fixture(false, null, [], () => pending);
  await f.mount();
  assert.equal(f.nodes('Spinner').length, 0);
  f.check('Select PR1', true);
  const check = f.click('Check selected');
  f.render();
  assert.equal(f.nodes('Spinner').length, 1);
  release();
  await check;
  assert.equal(f.nodes('Spinner').length, 0);
});

test('a second Check selected click delivered before the host re-renders is ignored', async () => {
  const f = fixture();
  await f.mount();
  for (const key of ['PR1', 'PR3', 'PR5']) f.check(`Select ${key}`, true);
  const button = f.button('Check selected');
  button.props.onClick();
  button.props.onClick();
  await f.settle();
  assert.equal(f.calls.filter((c) => c.name === 'settings-health').length, 3);
});

test('a running configuration started on another page stays reviewable for release', async () => {
  const running = {
    revision: 4,
    data: {
      id: 'run',
      status: 'running',
      started: Date.now() - 200_000,
      index: 0,
      entries: [{ projectId: '1', fingerprint: 'f', status: 'waiting' }],
    },
  };
  const other = fixture(false, running);
  await other.mount();
  assert.match(other.text(), /started on another page is unfinished/);
  await other.click('Review saved configuration');
  assert.equal(other.nodes('ConfigurationDialog').length, 1);
});

test('permission denial survives a subsequent configuration-progress failure', async () => {
  const denial = 'This needs the Jira permission Administer Jira.';
  const f = fixture(Error(denial), Error(denial));
  await f.mount();
  assert.match(f.text(), /This needs the Jira permission Administer Jira\./);
  assert.doesNotMatch(f.text(), /Saved configuration progress could not be checked/);
  assert.equal(f.button('Configure selected').props.isDisabled, true);
  assert.equal(f.nodes('ConfigurationDialog').length, 0);
});

test('progress failure remains visible when inventory succeeds', async () => {
  const f = fixture(false, Error('Unavailable'));
  await f.mount();
  assert.match(f.text(), /Saved configuration progress could not be checked/);
  assert.equal(f.button('Configure selected').props.isDisabled, true);
});

test('inventory and progress errors are announced in the status region instead of its prompt', async () => {
  for (const [f, error] of [
    [fixture(Error('Inventory unavailable')), /Inventory unavailable/],
    [fixture(false, Error('Unavailable')), /Saved configuration progress could not be checked/],
  ]) {
    await f.mount();
    const status = f.nodes('Box').find((b) => b.props.role === 'status');
    const text = [status]
      .flatMap(function texts(n) {
        if (!n || typeof n !== 'object') return [];
        if (Array.isArray(n)) return n.flatMap(texts);
        return n.type === 'Text'
          ? [[n.props.children].flat(Infinity).join('')]
          : texts(n.props?.children);
      })
      .join('\n');
    assert.match(text, error);
    assert.doesNotMatch(text, /Select spaces, then choose Check selected/);
  }
});

test('the space the page was opened from stays reachable when the inventory misses it', async () => {
  const f = fixture(false, null, [], undefined, { projectId: '500' });
  await f.mount();
  const rows = f.nodes('DynamicTable')[0].props.rows;
  assert.equal(rows.length, 101);
  assert.ok(rows.some((row) => row.key === '500'));
  const listed = fixture(false, null, [], undefined, { projectId: '5' });
  await listed.mount();
  assert.equal(listed.nodes('DynamicTable')[0].props.rows.length, 100);
});

test('a failed affected-space check stays with that space and never locks configuration', async () => {
  const record = {
    revision: 2,
    data: { id: 'old', status: 'stopped', inspectProject: '2' },
  };
  const f = fixture(false, record);
  await f.mount();
  await f.click('Check affected space');
  // The failure is shown once, in that space's details, not as a page-level error.
  assert.equal(f.text().match(/Access denied/g)?.length, 1);
  assert.equal(f.nodes('Modal').length, 1);
  assert.equal(f.nodes('Lozenge').filter((n) => n.props.children[0] === 'Check failed').length, 1);
  f.check('Select PR5', true);
  assert.equal(f.button('Configure selected').props.isDisabled, false);
});

test('company- and team-managed spaces each have their own tab, counts and selection', async () => {
  const f = fixture(false, null, [], undefined, undefined, ['10', '11']);
  await f.mount();
  const tabs = () => f.nodes('Tab').map((t) => t.props.children[0]);
  assert.deepEqual(tabs(), ['Company-managed (98)', 'Team-managed (2)']);
  assert.equal(f.nodes('Tabs')[0].props.selected, 0);
  assert.equal(f.nodes('DynamicTable')[0].props.rows.length, 98);
  assert.match(f.text('Button'), /All spaces \(98\)/);
  assert.doesNotMatch(f.text(), /Team-managed/);
  f.check('Select PR1', true);
  f.search('PR1');
  assert.match(f.text(), /2 matches in team-managed spaces\./);
  await f.click('Show team-managed');
  assert.equal(f.nodes('Tabs')[0].props.selected, 1);
  assert.match(f.text(), /0 selected/);
  assert.deepEqual(
    f.nodes('DynamicTable')[0].props.rows.map((r) => r.key),
    ['10', '11'],
  );
  assert.ok(
    f
      .nodes('DynamicTable')[0]
      .props.head.cells.some((c) => c.content === 'Agent Prompts on layouts'),
  );
  // The search stays across tabs and points back at the other kind's matches.
  assert.match(f.text(), /10 matches in company-managed spaces\./);
  f.nodes('Tabs')[0].props.onChange(0);
  f.render();
  assert.equal(f.nodes('DynamicTable')[0].props.head.cells.length, 5);
});
test('the space configuration opens on the current space’s kind', async () => {
  const f = fixture(false, null, [], undefined, { projectId: '10' }, ['10']);
  await f.mount();
  assert.equal(f.nodes('Tabs')[0].props.selected, 1);
  assert.match(f.text(), /PR10 · Current space/);
});
test('a site with only team-managed spaces has no tabs and marks them in the list', async () => {
  const team = Array.from({ length: 100 }, (_, i) => String(i + 1));
  const f = fixture(false, null, [], undefined, undefined, team);
  await f.mount();
  assert.equal(f.nodes('Tabs').length, 0);
  assert.match(f.text(), /PR10 · Team-managed/);
});
test('team-managed spaces reach the dialog with their style', async () => {
  const f = fixture(false, null, [], undefined, undefined, ['10']);
  await f.mount();
  f.nodes('Tabs')[0].props.onChange(1);
  f.render();
  f.check('Select PR10', true);
  await f.click('Configure selected');
  const dialog = f.nodes('ConfigurationDialog')[0];
  assert.deepEqual(JSON.parse(JSON.stringify(dialog.props.projects)), [
    { id: '10', key: 'PR10', name: 'Project 10', teamManaged: true },
  ]);
  // A team-managed space's saved type is its own, never the dialog's global prompt type.
  assert.equal('initialType' in dialog.props, false);
});

/**
 * A partial inventory of `count` spaces (`team` marked team-managed) opened from space 500, which
 * the inventory misses: its row is a stand-in listed as company-managed until a check shows it is
 * team-managed.
 */
function standInFixture({ team = [], count = 12 } = {}) {
  const calls = [];
  const projects = Array.from({ length: count }, (_, i) => ({
    id: String(i + 1),
    key: `PR${i + 1}`,
    name: `Project ${i + 1}`,
    teamManaged: team.includes(String(i + 1)),
  }));
  const call = async (name, p) => {
    calls.push({ name, p });
    if (name === 'settings-projects') return { projects, incomplete: true };
    if (name === 'configuration-status') return null;
    assert.equal(name, 'settings-health');
    const listed = projects.find((x) => x.id === p.projectId);
    const teamManaged = listed ? listed.teamManaged : p.projectId === '500';
    return {
      project: { id: p.projectId, key: listed?.key ?? 'TEAM', teamManaged },
      state: { revision: 1, data: { type: '7' } },
      types: [{ id: '7', name: 'Prompt' }],
      checks: [{ ok: true, label: 'Type', detail: 'Available' }],
      ...(teamManaged ? { layouts: [{ id: '7', name: 'Prompt', present: false }] } : {}),
    };
  };
  const f = render(call, calls, { projectId: '500' });
  const rows = () => f.nodes('DynamicTable')[0].props.rows.map((r) => r.key);
  return {
    ...f,
    rows,
    tab: () => f.nodes('Tabs')[0]?.props.selected,
    /** The kinds of the spaces the configuration dialog opened with, or undefined. */
    dialogKinds() {
      const dialog = f.nodes('ConfigurationDialog')[0];
      return dialog && [...dialog.props.projects].map((p) => [p.id, p.teamManaged]);
    },
    async details(key) {
      const row = f.nodes('DynamicTable')[0].props.rows.find((r) => r.key === key);
      row.cells.at(-1).content.props.onClick();
      await f.settle();
      await f.click('Close');
    },
  };
}
test('a stand-in that Check selected shows is team-managed leaves the selection, and the view stays', async () => {
  const f = standInFixture();
  await f.mount();
  assert.equal(f.tab(), undefined);
  f.check('Select PR1', true);
  f.check('Select 500', true);
  await f.click('Check selected');
  // The stand-in moves to the Team-managed tab; the view stays on company-managed spaces.
  assert.equal(f.tab(), 0);
  assert.ok(!f.rows().includes('500'));
  assert.match(f.text(), /1 selected/);
  assert.match(
    f.text(),
    /1 space is team-managed and was taken out of the selection: company-managed and team-managed spaces are configured separately\./,
  );
  await f.click('Configure selected');
  assert.deepEqual(f.dialogKinds(), [['1', false]]);
});
test('a stand-in that View details shows is team-managed never reaches the company dialog', async () => {
  const f = standInFixture();
  await f.mount();
  f.check('Select PR1', true);
  f.check('Select PR2', true);
  await f.click('Check selected');
  f.check('Select 500', true);
  await f.details('500');
  assert.equal(f.tab(), 0);
  assert.match(f.text(), /2 selected/);
  await f.click('Configure selected');
  assert.deepEqual(f.dialogKinds(), [
    ['1', false],
    ['2', false],
  ]);
});
test('a stand-in that View details shows is team-managed says why it left the selection', async () => {
  const f = standInFixture();
  await f.mount();
  f.check('Select PR1', true);
  f.check('Select 500', true);
  assert.match(f.text(), /2 selected/);
  await f.details('500');
  assert.match(f.text(), /1 selected/);
  assert.match(
    f.text(),
    /^1 space is team-managed and was taken out of the selection: company-managed and team-managed spaces are configured separately\.$/m,
  );
});
test('select all on the Company-managed tab, then a check that moves the stand-in, configures one kind', async () => {
  const f = standInFixture({ team: ['10', '11'] });
  await f.mount();
  assert.equal(f.tab(), 0);
  f.check('Select all matching spaces', true);
  assert.match(f.text(), /11 selected/);
  await f.click('Check selected');
  assert.match(f.text(), /10 selected/);
  await f.click('Configure selected');
  assert.equal(f.dialogKinds().length, 10);
  assert.ok(f.dialogKinds().every(([, team]) => !team));
});
test('a stand-in that moved earlier stays out of a later Configure that checks another space', async () => {
  const f = standInFixture({ team: ['10'] });
  await f.mount();
  f.check('Select 500', true);
  await f.click('Check selected');
  // Configure selected checks only PR1, which is unchecked; the moved stand-in is not selected.
  f.check('Select PR1', true);
  await f.click('Configure selected');
  assert.deepEqual(f.dialogKinds(), [['1', false]]);
  // On the Team-managed tab the stand-in is configured on its own.
  f.nodes('ConfigurationDialog')[0].props.onClose(false);
  f.render();
  f.nodes('Tabs')[0].props.onChange(1);
  f.render();
  f.check('Select 500', true);
  await f.click('Configure selected');
  assert.deepEqual(f.dialogKinds(), [['500', true]]);
});
test('Configure selected on an unchecked stand-in takes it out and opens nothing', async () => {
  const f = standInFixture();
  await f.mount();
  f.check('Select PR1', true);
  f.check('Select 500', true);
  await f.click('Configure selected');
  assert.equal(f.dialogKinds(), undefined);
  assert.equal(f.tab(), 0);
  assert.match(f.text(), /1 selected/);
  assert.match(
    f.text(),
    /1 space is team-managed and was taken out of the selection: .* Review the selection, then configure again\./,
  );
});
test('an unfinished configuration says whether this page started it', async () => {
  const run = {
    revision: 3,
    data: {
      id: 'run',
      status: 'ready',
      index: 0,
      entries: [{ projectId: '1', fingerprint: 'f', status: 'waiting' }],
    },
  };
  const own = fixture(false, run, ['run']);
  await own.mount();
  assert.match(own.text(), /This page’s configuration is unfinished/);
  assert.doesNotMatch(own.text(), /another page/);
  const other = fixture(false, run);
  await other.mount();
  assert.match(other.text(), /A configuration started on another page is unfinished/);
});
test('Review saved configuration and Check affected space keep focus while their action runs', async () => {
  const run = {
    revision: 3,
    data: {
      id: 'run',
      status: 'ready',
      index: 0,
      entries: [{ projectId: '1', fingerprint: 'f', status: 'waiting' }],
    },
  };
  const reviewing = fixture(false, run);
  await reviewing.mount();
  await reviewing.click('Review saved configuration');
  assert.equal(reviewing.nodes('ConfigurationDialog').length, 1);
  assert.equal(reviewing.button('Review saved configuration').props.isDisabled, false);
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const inspecting = fixture(
    false,
    {
      revision: 2,
      data: { id: 'old', status: 'stopped', inspectProject: '4' },
    },
    [],
    () => held,
  );
  await inspecting.mount();
  const check = inspecting.click('Check affected space');
  await new Promise((resolve) => setImmediate(resolve));
  inspecting.render();
  assert.equal(inspecting.button('Check affected space').props.isDisabled, false);
  release();
  await check;
});
test('the active status filter is marked as selected, not by colour alone', async () => {
  const f = fixture();
  await f.mount();
  const filter = (label) =>
    f.nodes('Button').find((b) => b.props.children.flat(Infinity).join('').startsWith(label));
  assert.equal(filter('All spaces').props.isSelected, true);
  assert.equal(filter('Healthy').props.isSelected, false);
  filter('Healthy').props.onClick();
  f.render();
  assert.equal(filter('Healthy').props.isSelected, true);
  assert.equal(filter('All spaces').props.isSelected, false);
});
test('the inventory limit line counts only the spaces the inventory listed', async () => {
  const projects = Array.from({ length: 3 }, (_, i) => ({
    id: String(i + 1),
    key: `PR${i + 1}`,
    name: `P${i + 1}`,
    teamManaged: false,
  }));
  const call = async (name) => {
    if (name === 'settings-projects') return { projects, incomplete: true };
    if (name === 'configuration-status') return null;
    assert.fail(name);
  };
  // Opened from a space the truncated inventory missed, which the view adds to its rows.
  const f = render(call, [], { projectId: '99' });
  await f.mount();
  assert.equal(f.nodes('DynamicTable')[0].props.rows.length, 4);
  assert.match(f.text(), /Showing the first 3 supported spaces/);
});

test('an unlicensed installation is named above the inventory, which stays usable', async () => {
  const projects = [{ id: '1', key: 'PR1', name: 'P1', teamManaged: false }];
  for (const licensed of [false, true]) {
    const call = async (name) => {
      if (name === 'settings-projects') return { projects, incomplete: false, licensed };
      if (name === 'configuration-status') return null;
      assert.fail(name);
    };
    const f = render(call, [], {});
    await f.mount();
    const titles = f.nodes('SectionMessage').map((n) => n.props.title);
    assert.deepEqual(titles, licensed ? [] : ['No active subscription']);
    if (!licensed)
      assert.match(f.text(), /Removing setup and recovering interrupted changes stay available/);
    // Selection and Configure selected stay available: removing setup goes through them.
    f.check('Select PR1', true);
    assert.equal(f.button('Configure selected').props.isDisabled, false);
  }
});
