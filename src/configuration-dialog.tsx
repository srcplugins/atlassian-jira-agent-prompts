import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  Button,
  Checkbox,
  DynamicTable,
  Heading,
  HelperMessage,
  Inline,
  Spinner,
  Label,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ProgressBar,
  ProgressTracker,
  SectionMessage,
  Select,
  Stack,
  Text,
  Textfield,
  xcss,
} from '@forge/react';
import { call } from './client';
import { readSpaces } from './space-reads';
import { finished } from './batch-status';
import { runKeys } from './run-keys';
import { createLatch } from './shared/latch.mjs';
import type {
  createConfigurationBatch,
  BatchRecord,
  InventoryProject,
} from './configuration-batch';
import type { createSettings, ReloadChoice } from './settings';
type Catalog = Awaited<ReturnType<ReturnType<typeof createConfigurationBatch>['catalog']>>;
type Plan = Awaited<ReturnType<ReturnType<typeof createSettings>['preview']>>;
type Options = Awaited<ReturnType<ReturnType<typeof createSettings>['options']>>;
type ScreenOptions = Extract<Options, { teamManaged?: undefined }>;
type OwnOptions = Extract<Options, { teamManaged: true }>;
/** One space's review: its plan, the reason the app can't change it (`blocked`), or why the review
 * itself failed (`error`), which another review may not repeat. */
type Reviewed = { id: string; value?: Plan; blocked?: string; error?: string };
type ScreenChange = Plan['screens']['changes'][number];
const fieldName = (field: string) =>
  field === 'summary' ? 'Summary' : field === 'description' ? 'Description' : 'Agent Prompts';
type Change = { op: 'Add' | 'Remove' | 'Change' | 'Keep'; text: string };
const appearance = {
  Add: 'success',
  Remove: 'removed',
  Change: 'moved',
  Keep: 'default',
} as const;
// A badge keeps its full width when the change beside it wraps; Lozenge alone shrinks to "Ch…".
const badge = xcss({ minWidth: 'max-content' });
/** The changes of one reviewed space, in words; record-only screen changes are not listed. */
function changes(plan: Plan, typeName: (id: string) => string): Change[] {
  const unlink = 'unlink' in plan && plan.unlink;
  const own = 'teamManaged' in plan && plan.teamManaged;
  return [
    ...(unlink && plan.old ? [{ op: 'Remove', text: 'App setup and preferences' } as Change] : []),
    ...(own && !unlink && !plan.old
      ? [{ op: 'Add', text: `Prompt type: ${plan.typeName}` } as Change]
      : []),
    ...(!unlink && plan.old && plan.old !== plan.type
      ? [{ op: 'Change', text: `Prompt type: ${typeName(plan.old)} → ${plan.typeName}` } as Change]
      : []),
    ...(plan.attach
      ? [{ op: 'Add', text: `${plan.typeName} work type to ${plan.scheme.name}` } as Change]
      : []),
    ...plan.screens.changes.flatMap((c): Change[] =>
      c.action === 'add' || c.action === 'require'
        ? [{ op: 'Add', text: `${fieldName(c.field)} to ${c.screen.name}` }]
        : c.action === 'remove'
          ? [{ op: 'Remove', text: `Agent Prompts from ${c.screen.name}` }]
          : c.action === 'leave'
            ? [
                {
                  op: 'Keep',
                  text: `Agent Prompts on ${c.screen.name} (another configured space uses it)`,
                },
              ]
            : [],
    ),
    ...plan.screens.present.map((screen): Change => ({
      op: 'Keep',
      text: `Agent Prompts on ${screen.name} (added outside the app)`,
    })),
  ];
}
/** Whether a removal review has anything to remove: a saved type or a screen change. A space
 * with neither is left out of the run. */
const removes = (plan: Plan) => !!plan.old || plan.screens.changes.length > 0;
const PAGE = 5;
const pageOf = <T,>(items: T[], page: number) => items.slice(page * PAGE, (page + 1) * PAGE);
type Layout = { name: string; present?: boolean };
/** Where a team-managed space's Agent Prompts field is, from its last check; a layout that could
 * not be read is never shown as missing the field. */
function layoutHint(layouts?: Layout[]) {
  const on = (layouts ?? []).filter((l) => l.present).map((l) => l.name);
  if (on.length) return `Agent Prompts is on the layout of ${on.join(', ')}.`;
  return layouts?.length && layouts.every((l) => l.present === false)
    ? 'Agent Prompts isn’t on any work type’s layout yet. Add it in Space settings → Work types so people can choose prompts.'
    : '';
}
/**
 * Configures spaces of one kind. Company-managed spaces share a global prompt type and get screen
 * changes over three steps; team-managed spaces each choose one of their own work types on one
 * screen, then confirm. Saved progress, recovery and results are the same for both.
 */
export function ConfigurationDialog({
  projects,
  inventory,
  initialType,
  layouts = {},
  onClose,
  onBusy,
}: {
  projects: InventoryProject[];
  /** Every space the health view loaded, for naming spaces outside the selection; incomplete
   * when the inventory was truncated or could not be read. */
  inventory: { projects: Omit<InventoryProject, 'teamManaged'>[]; incomplete: boolean };
  initialType?: string;
  /** Each checked team-managed space's work type layouts, for the field placement hint. */
  layouts?: Record<string, Layout[]>;
  onClose: (mutated: boolean) => void;
  onBusy: (value: boolean) => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [ids, setIds] = useState(projects.map((p) => p.id));
  const [mode, setMode] = useState('existing');
  const [type, setType] = useState('');
  const [name, setName] = useState('');
  // New each time "Create a new type" is chosen: its name field starts again with `name`.
  const [nameField, setNameField] = useState(0);
  // What that field shows, and which one it is. A press can come before the last key's render
  // reaches the page, whose buttons then still hold the render before it: Next and the review
  // read this.
  const onPage = useRef({ name: '', nameField: 0 });
  // Keep is the default, so configuring a space again never changes its reload preference unasked.
  const [reloadAfterSave, setReloadAfterSave] = useState<ReloadChoice>('keep');
  const [plans, setPlans] = useState<Reviewed[]>([]);
  const [record, setRecord] = useState<BatchRecord | null>(null);
  const [busy, setBusy] = useState(false);
  // The footer button whose action is running.
  const [pressed, setPressed] = useState('');
  // Back presses so far and the step the last one opened (0 once a step moves forward). autoFocus
  // applies only on mount, so the button that takes focus after Back gets a key with the count.
  const [back, setBack] = useState({ count: 0, to: 0 });
  const [uncertain, setUncertain] = useState(false);
  // Check saved progress only reads, so it never says changes are being applied.
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');
  const [sharedAck, setSharedAck] = useState(false);
  const [screenAck, setScreenAck] = useState(false);
  // Work types offered per space are read once, when the Work types step first opens; they do
  // not depend on the prompt type, which is left out where they are shown. A choice starts from
  // the space's saved selection.
  const [screenOptions, setScreenOptions] = useState<
    Record<string, ScreenOptions['availableTypes']>
  >({});
  // A team-managed space's own standard work types and its prompt type, read in the same request;
  // the choice starts from the space's saved type while it is still one of them.
  const [promptOptions, setPromptOptions] = useState<Record<string, OwnOptions['promptTypes']>>({});
  const [promptChoice, setPromptChoice] = useState<Record<string, string>>({});
  // Each team-managed space's saved type, from that read, for the "Was:" note and Remove setup.
  const [savedPrompt, setSavedPrompt] = useState<Record<string, string>>({});
  // The saved type's name where it is one of Jira's built-in work types, which aren't offered.
  const [savedBuiltIn, setSavedBuiltIn] = useState<Record<string, string>>({});
  // A space's work types could not be read; the team-managed screen offers to read them again.
  const [optionsFailed, setOptionsFailed] = useState(false);
  const [screenChoice, setScreenChoice] = useState<Record<string, string[]>>({});
  // Each space's saved selection, from that read, for the "Was:" note.
  const [savedTypes, setSavedTypes] = useState<Record<string, string[]>>({});
  const [bulk, setBulk] = useState<string[]>([]);
  const [bulkApplied, setBulkApplied] = useState<string[]>([]);
  // 1 prompt type, 2 work types (skipped when removing setup), 3 review.
  const [step, setStep] = useState(1);
  const [page, setPage] = useState(0);
  // Spaces reviewed or configured so far in the running request, for the spinner.
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [abandonedAck, setAbandonedAck] = useState(false);
  // UI Kit can deliver a second click before the disabled tree reaches the host.
  const latch = useRef(createLatch()).current;
  // Any input change starts a new review revision; a review that returns after one is dropped.
  const reviewRevision = useRef(0);
  const active = !!record && !finished(record.data.status);
  // Only the page that started a run holds its key and can continue it.
  const ownRun = !!record && !!runKeys.get(record.data.id);
  // The admin page selects spaces of one kind. Team-managed spaces each use one of their own work
  // types; the global prompt type and screens are for company-managed spaces.
  const team = projects.length > 0 && projects.every((p) => p.teamManaged);
  const inputOf = (m: string, named: string) =>
    m === 'unlink'
      ? { unlink: true }
      : team
        ? { reloadAfterSave }
        : { ...(m === 'existing' ? { type } : { name: named }), reloadAfterSave };
  // Apply sends the name its own render shows in the review.
  const input = inputOf(mode, name);
  /** The input one space is reviewed with; `m` is a mode chosen in the same click. */
  const inputFor = (id: string, m = mode) =>
    m !== 'unlink' && team
      ? { ...(promptChoice[id] ? { type: promptChoice[id] } : {}), reloadAfterSave }
      : inputOf(m, onPage.current.name);
  const missingPrompt = mode !== 'unlink' && team && ids.some((id) => !promptChoice[id]);
  // Spaces without a chosen type outside the page of five shown.
  const typeElsewhere = missingPrompt
    ? ids.filter((id, i) => !promptChoice[id] && Math.floor(i / PAGE) !== page)
    : [];
  const modeOptions = [
    { value: 'existing', label: 'Use an existing type', isDisabled: !catalog?.typesAvailable },
    { value: 'create', label: 'Create a new type', isDisabled: !catalog?.typesAvailable },
    { value: 'unlink', label: 'Remove setup from selected spaces' },
  ];
  const single = ids.length === 1;
  const reloadOptions: { value: ReloadChoice; label: string }[] = [
    { value: 'keep', label: single ? 'Keep this space’s setting' : 'Keep each space’s setting' },
    { value: 'on', label: 'On for all selected spaces' },
    { value: 'off', label: 'Off for all selected spaces' },
  ];
  const shared = [
    ...new Map(
      plans
        .filter((p) => p.value?.attach && p.value.scheme.projectIds.length > 1)
        .map((p) => [p.value!.scheme.id, p.value!.scheme]),
    ).values(),
  ];
  const sharedScreens = [
    ...new Map(
      plans.flatMap((p) =>
        (p.value?.screens.changes ?? [])
          .filter((c) => c.impact?.shared)
          .map(
            (c) =>
              [
                `${c.screen.id}:${c.field}:${c.action}`,
                { change: c, spaces: p.value!.screenProjects[c.screen.id] ?? [] },
              ] as const,
          ),
      ),
    ).values(),
  ];
  const screenEffect = (c: ScreenChange) =>
    c.action === 'remove'
      ? 'Agent Prompts removed'
      : `${fieldName(c.field)} added${c.action === 'require' ? ' (create screen)' : ''}`;
  /** Drops the review of `spaces` only; the acknowledgements cover the whole review, so any
   * change resets them. */
  function dropPlans(spaces: string[]) {
    reviewRevision.current++;
    setPlans((ps) => ps.filter((p) => !spaces.includes(p.id)));
    setSharedAck(false);
    setScreenAck(false);
  }
  function clearReview() {
    reviewRevision.current++;
    setPlans([]);
    setSharedAck(false);
    setScreenAck(false);
  }
  const affectedLabel = (scheme: Plan['scheme'], id: string) => {
    const p =
      scheme.projects?.find((project) => project.id === id) ??
      inventory.projects.find((project) => project.id === id);
    return p?.key ? `${p.key}${p.name ? ` — ${p.name}` : ''}` : `Space ID ${id}`;
  };

  function run(fn: () => Promise<void>, key = '') {
    return latch.run(async () => {
      setBusy(true);
      setPressed(key);
      onBusy(true);
      setMessage('');
      try {
        await fn();
      } catch (e) {
        setMessage(
          e instanceof Error ? e.message : 'Configuration could not finish. Check saved progress.',
        );
      } finally {
        setBusy(false);
        setPressed('');
        setProgress(null);
        onBusy(false);
      }
    });
  }
  useEffect(() => {
    void run(async () => {
      await Promise.all([
        (async () => {
          // Team-managed spaces never use a global type: their own types are read at once, as
          // their one screen shows them.
          if (team) {
            setCatalog({ typesAvailable: false, types: [] });
            await readOptions(ids);
            return;
          }
          try {
            const c = await call<Catalog>('configuration-catalog', {});
            setCatalog(c);
            setType(
              c.types.find((t) => t.id === initialType)?.id ??
                c.types.find((t) => t.name === 'Prompt')?.id ??
                '',
            );
          } catch {
            setCatalog({ typesAvailable: false, types: [] });
          }
        })(),
        (async () => {
          try {
            const current = await call<BatchRecord | null>('configuration-status', {});
            setRecord(current);
            setAttempted(!!current && !finished(current.data.status));
          } catch {
            setUncertain(true);
            setMessage(
              'Saved progress could not be checked. Check saved progress before continuing.',
            );
          }
        })(),
      ]);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Catalog is loaded once per modal; subsequent recovery is explicitly read-only.
  }, []);
  // A space outside the loaded inventory (or the stand-in used when the inventory failed, whose
  // key is its ID) is labelled by ID rather than shown as a bare number.
  const label = (id: string) => {
    const p =
      inventory.projects.find((project) => project.id === id) ??
      projects.find((project) => project.id === id);
    return p && p.key !== p.id ? `${p.key} — ${p.name}` : `Space ID ${id}`;
  };
  const typeName = (id: string) =>
    catalog?.types.find((t) => t.id === id)?.name ??
    [...Object.values(screenOptions), ...Object.values(promptOptions)]
      .flat()
      .find((t) => t.id === id)?.name ??
    `Work type ID ${id}`;
  /** Reviews `spaces` with the current input, keeping the other spaces' reviews; false when the
   * input changed meanwhile. */
  async function review(spaces: string[], m = mode) {
    dropPlans(spaces);
    const started = reviewRevision.current;
    setProgress({ done: 0, total: spaces.length });
    const reviewed = await readSpaces(
      spaces,
      (id) =>
        call<Plan>('configuration-preview', {
          projectId: id,
          ...inputFor(id, m),
          // The prompt type itself is never offered for its own screens.
          ...(m !== 'unlink' && !team && screenChoice[id]
            ? {
                screenTypes: screenChoice[id].filter((t) => mode !== 'existing' || t !== type),
              }
            : {}),
        }),
      (results) => setProgress({ done: results.length, total: spaces.length }),
    );
    if (started !== reviewRevision.current) {
      setMessage('The selection changed during the review. Review changes again.');
      return false;
    }
    setPlans((ps) => [
      ...ps.filter((p) => !spaces.includes(p.id)),
      ...reviewed.map((p) =>
        p.value && 'blocked' in p.value && p.value.blocked
          ? { id: p.id, blocked: p.value.blocked }
          : p,
      ),
    ]);
    return true;
  }
  /** Reads the work types `spaces` offer, keeping what was read before; false when one could not
   * be read, so the step stays where it is and a later Next reads only what is missing. */
  async function readOptions(spaces: string[]) {
    if (!spaces.length) return true;
    setProgress({ done: 0, total: spaces.length });
    const read = await readSpaces(
      spaces,
      (id) => call<Options>('configuration-options', { projectId: id }),
      (results) => setProgress({ done: results.length, total: spaces.length }),
    );
    const company = read.flatMap((p) =>
      p.value && !p.value.teamManaged ? [{ id: p.id, value: p.value }] : [],
    );
    const own = read.flatMap((p) => (p.value?.teamManaged ? [{ id: p.id, value: p.value }] : []));
    setScreenOptions((o) => ({
      ...o,
      ...Object.fromEntries(company.map((p) => [p.id, p.value.availableTypes])),
    }));
    const saved = Object.fromEntries(company.map((p) => [p.id, p.value.screenTypes]));
    setScreenChoice((c) => ({ ...saved, ...c }));
    setSavedTypes((s) => ({ ...saved, ...s }));
    setPromptOptions((o) => ({
      ...o,
      ...Object.fromEntries(own.map((p) => [p.id, p.value.promptTypes])),
    }));
    const ownSaved = Object.fromEntries(
      own.flatMap((p) => (p.value.type ? [[p.id, p.value.type]] : [])),
    );
    const ownChoice = Object.fromEntries(
      own.flatMap((p) =>
        p.value.type && p.value.promptTypes.some((t) => t.id === p.value.type)
          ? [[p.id, p.value.type]]
          : [],
      ),
    );
    setPromptChoice((c) => ({ ...ownChoice, ...c }));
    setSavedPrompt((s) => ({ ...ownSaved, ...s }));
    setSavedBuiltIn((s) => ({
      ...Object.fromEntries(own.flatMap((p) => (p.value.builtIn ? [[p.id, p.value.builtIn]] : []))),
      ...s,
    }));
    const failed = read.find((p) => !p.value);
    setOptionsFailed(!!failed);
    if (failed) {
      setMessage(`Work types could not be read for ${label(failed.id)}: ${failed.error}`);
      return false;
    }
    return true;
  }
  /**
   * Moves to `next`. The Work types step needs only each space's work types, read once per
   * dialog; the Review step reviews the spaces whose review a change dropped (all of them at
   * first), that were blocked or that couldn't be reviewed, and keeps the rest.
   */
  const goTo = (next: number, m = mode, key = 'primary') => {
    // The field was emptied after this Next was rendered. The review explains an empty name itself.
    if (next === 2 && m === 'create' && !onPage.current.name.trim()) return;
    setBack((b) => ({ ...b, to: 0 }));
    void run(async () => {
      // A mode changed in the same click has not dropped the earlier review yet.
      const unreviewed =
        m === mode ? ids.filter((id) => !plans.some((p) => p.id === id && p.value)) : ids;
      const ok =
        next === 2
          ? await readOptions(ids.filter((id) => !screenOptions[id] && !promptOptions[id]))
          : unreviewed.length === 0 || (await review(unreviewed, m));
      if (ok) {
        setPage(0);
        setStep(next);
      }
    }, key);
  };
  async function observe() {
    const current = await call<BatchRecord | null>('configuration-status', {});
    setRecord(current);
    if (current && !finished(current.data.status)) setAttempted(true);
    setUncertain(false);
    clearReview();
    setStep(1);
    setAbandonedAck(false);
    if (!current) setMessage('No saved configuration run. Review changes before applying.');
  }
  async function advance(start: BatchRecord) {
    let current = start;
    const total = start.data.entries.length;
    setProgress({ done: start.data.index, total });
    while (current.data.status === 'ready') {
      const next = await call<BatchRecord>('configuration-advance', {
        id: current.data.id,
        revision: current.revision,
        key: runKeys.get(current.data.id),
      });
      setRecord(next);
      setProgress({ done: next.data.index, total });
      // A step that applied nothing (a brief outage before its claim) leaves the batch ready at
      // the same space. Stop instead of retrying it automatically: Continue reviewed changes
      // is the explicit way on. A step that made the type change or part of a space's screen
      // changes moves on: it leaves the remaining changes, even with none made yet.
      const at = (r: BatchRecord) => {
        const e = r.data.entries[r.data.index];
        return `${e?.applied ?? 0}:${e?.remaining?.length ?? '-'}`;
      };
      if (
        next.data.status === 'ready' &&
        next.data.index === current.data.index &&
        at(next) === at(current)
      ) {
        setMessage(next.data.entries[next.data.index]?.message ?? next.data.message ?? '');
        return;
      }
      current = next;
    }
  }
  async function apply() {
    // A removal leaves out the spaces that have no setup, so the result counts only real removals.
    const applied = mode === 'unlink' ? plans.filter((p) => removes(p.value!)) : plans;
    // The new run starts from the saved run's revision, which is no longer shown: until the new
    // run is recorded the dialog shows only its progress, never the earlier run's spaces.
    const revision = record?.revision ?? 0;
    setRecord(null);
    setAttempted(true);
    setUncertain(true);
    setProgress({ done: 0, total: applied.length });
    const { key, ...current } = await call<BatchRecord & { key: string }>('configuration-start', {
      ...input,
      ...(shared.length && sharedAck ? { allowShared: true } : {}),
      ...(sharedScreens.length && screenAck ? { allowSharedScreens: true } : {}),
      entries: applied.map((p) => ({
        projectId: p.id,
        fingerprint: p.value!.fingerprint,
        ...(mode === 'unlink'
          ? {}
          : team
            ? { type: p.value!.type! }
            : { screenTypes: p.value!.screenTypes }),
      })),
      revision,
    });
    runKeys.set(current.data.id, key);
    setRecord(current);
    clearReview();
    await advance(current);
    setUncertain(false);
  }
  const done = attempted && !!record && finished(record.data.status);
  const applying = (active || uncertain) && !checking;
  const steps =
    mode === 'unlink' ? ['Prompt type', 'Review'] : ['Prompt type', 'Work types', 'Review'];
  const stepIndex = step === 3 ? steps.length - 1 : step - 1;
  const reviewed = plans.length === ids.length && plans.length > 0 && !plans.some((p) => !p.value);
  const blocked = plans.some((p) => p.blocked);
  const failed = plans.some((p) => p.error);
  // The spaces left after excluding the blocked and unreviewed ones.
  const kept = plans.filter((p) => p.value).map((p) => p.id);
  const ready = reviewed && (mode !== 'unlink' || plans.some((p) => removes(p.value!)));
  // The pressed footer button shows that it is working and keeps keyboard focus, which a disabled
  // button would drop to the page; the other buttons are disabled meanwhile.
  const loading = (key: string) => busy && pressed === key;
  const held = (key: string) => busy && pressed !== key;
  // Apply to all offers every work type of the selected spaces except the prompt type.
  const bulkOptions = [
    ...new Map(
      ids
        .flatMap((id) => screenOptions[id] ?? [])
        .filter((t) => mode !== 'existing' || t.id !== type)
        .map((t) => [t.id, { value: t.id, label: t.name }]),
    ).values(),
  ];
  const pages = Math.ceil(ids.length / PAGE);
  // Buttons rather than Pagination: in Jira, Pagination's onChange did not deliver a usable page
  // number, which emptied the list.
  const pager = pages > 1 && (
    <Inline space="space.100" alignBlock="center">
      <Button isDisabled={busy || page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
        Previous spaces
      </Button>
      <Text>{`Spaces ${page * PAGE + 1}–${Math.min(ids.length, (page + 1) * PAGE)} of ${ids.length}`}</Text>
      <Button
        isDisabled={busy || page >= pages - 1}
        onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
      >
        Next spaces
      </Button>
    </Inline>
  );
  const reloadPicker = (
    <>
      <Label labelFor="configuration-reload">Reload work item after saving prompts</Label>
      <Select
        inputId="configuration-reload"
        isDisabled={busy}
        options={reloadOptions}
        value={reloadOptions.find((o) => o.value === reloadAfterSave)}
        onChange={(o) => {
          if (o && !Array.isArray(o)) {
            setReloadAfterSave(o.value);
            clearReview();
          }
        }}
      />
      <HelperMessage>Reloading can discard other unsaved edits on the work item.</HelperMessage>
    </>
  );
  return (
    <Modal
      width="large"
      // One height for every step, so the footer buttons stay in place; it fits the tallest step
      // (Work types with five spaces and their notes). Jira caps it at the window and the body scrolls.
      height={960}
      // Clicking outside the dialog or pressing Escape would discard the inputs and review; only the
      // footer button closes it.
      onClose={() => {}}
      shouldScrollInViewport={false}
    >
      <ModalHeader>
        <ModalTitle>
          {active || uncertain
            ? 'Configuration progress'
            : done
              ? 'Configuration results'
              : `Configure ${ids.length}${team ? ' team-managed' : ''} space${ids.length === 1 ? '' : 's'}`}
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          {catalog && !active && !uncertain && !done && (
            <>
              {!team && (
                <ProgressTracker
                  label="Configuration steps"
                  items={steps.map((s, i) => ({
                    id: s,
                    label: s,
                    percentageComplete: i < stepIndex ? 100 : 0,
                    status: i < stepIndex ? 'visited' : i === stepIndex ? 'current' : 'unvisited',
                  }))}
                />
              )}
              {step === 1 && team && (
                <>
                  <Text>
                    {`Choose which of ${single ? 'the space’s' : 'each space’s'} own work types holds prompts. Every work item of that type can then be chosen as a prompt.`}
                  </Text>
                  {pageOf(ids, page).map((id) => {
                    const own = (promptOptions[id] ?? []).map((t) => ({
                      value: t.id,
                      label: t.name,
                    }));
                    const stale =
                      !!savedPrompt[id] && !own.some((o) => o.value === savedPrompt[id]);
                    const was =
                      savedPrompt[id] && promptChoice[id] !== savedPrompt[id]
                        ? savedBuiltIn[id]
                          ? `Was: ${savedBuiltIn[id]}, one of Jira’s built-in work types, which can’t hold prompts. `
                          : `Was: ${typeName(savedPrompt[id])}${stale ? ', which is no longer one of this space’s standard work types' : ''}. `
                        : '';
                    const hint =
                      promptOptions[id] && !own.length
                        ? 'This space has no work type that can hold prompts. Create one only for prompts, such as Prompt, in Space settings → Work types, then reopen this dialog.'
                        : layoutHint(layouts[id]);
                    return (
                      <Stack key={id} space="space.050">
                        <Label
                          labelFor={`prompt-type-${id}`}
                        >{`Prompt work type for ${label(id)}`}</Label>
                        <Select
                          inputId={`prompt-type-${id}`}
                          isSearchable
                          isDisabled={busy || !own.length}
                          placeholder="Choose a work type"
                          options={own}
                          value={own.find((o) => o.value === promptChoice[id]) ?? null}
                          onChange={(o) => {
                            if (o && !Array.isArray(o)) {
                              setPromptChoice((c) => ({ ...c, [id]: o.value }));
                              dropPlans([id]);
                            }
                          }}
                        />
                        {(was || hint) && (
                          <Text size="small" color="color.text.subtlest">
                            {`${was}${hint}`}
                          </Text>
                        )}
                      </Stack>
                    );
                  })}
                  {pager}
                  {/* Review changes waits for every space's type, so name those on other pages. */}
                  {typeElsewhere.length > 0 && (
                    <Text>{`A prompt work type is still needed for ${typeElsewhere.map(label).join(', ')}.`}</Text>
                  )}
                  {reloadPicker}
                </>
              )}
              {step === 1 && !team && (
                <>
                  {!catalog.typesAvailable && (
                    <Text>
                      Work types could not be loaded. You can still remove setup from the selected
                      spaces. Reopen this dialog to retry type configuration.
                    </Text>
                  )}
                  {inventory.incomplete && (
                    <Text>
                      The space inventory is incomplete. Changes are limited to the spaces you
                      selected before opening this dialog.
                    </Text>
                  )}
                  <Label labelFor="configuration-mode">Prompt work type</Label>
                  <Select
                    inputId="configuration-mode"
                    isDisabled={busy}
                    options={modeOptions}
                    value={modeOptions.find((o) => o.value === mode)}
                    onChange={(o) => {
                      if (o && !Array.isArray(o)) {
                        setMode(o.value);
                        if (o.value === 'create') setNameField(++onPage.current.nameField);
                        clearReview();
                      }
                    }}
                  />
                  {mode === 'existing' ? (
                    <>
                      <Label labelFor="configuration-type">Existing type</Label>
                      <Select
                        inputId="configuration-type"
                        isSearchable
                        isDisabled={busy || !catalog.typesAvailable}
                        options={catalog.types.map((t) => ({ value: t.id, label: t.name }))}
                        value={
                          catalog.types
                            .filter((t) => t.id === type)
                            .map((t) => ({ value: t.id, label: t.name }))[0] ?? null
                        }
                        onChange={(o) => {
                          if (o && !Array.isArray(o)) {
                            setType(o.value);
                            clearReview();
                          }
                        }}
                      />
                    </>
                  ) : mode === 'create' ? (
                    <>
                      <Label labelFor="configuration-name">New type name</Label>
                      {/* No `value`: UI Kit puts a field with one back to its last rendered text after
                          each key, until the next render crosses the bridge, so a key pressed
                          meanwhile would lose letters. `defaultValue` is what a new field starts
                          with. */}
                      <Textfield
                        key={nameField}
                        id="configuration-name"
                        defaultValue={name}
                        isDisabled={busy || !catalog.typesAvailable}
                        onChange={(e) => {
                          // A key in a field since replaced isn't shown.
                          if (nameField !== onPage.current.nameField) return;
                          onPage.current.name = e.target.value;
                          setName(e.target.value);
                          clearReview();
                        }}
                      />
                      <Text>
                        Creates one global Jira work type. Review its availability in default/shared
                        schemes; other spaces may be affected.
                      </Text>
                    </>
                  ) : (
                    <Text>
                      Clears the app’s setup and preferences for the selected spaces and removes the
                      Agent Prompts field from screens the app added it to, unless another
                      configured space still uses that screen. Work items, their selected prompts,
                      copied instructions and Jira work types stay in place.
                    </Text>
                  )}
                  {mode !== 'unlink' && reloadPicker}
                  <Heading as="h2" size="small">
                    Selected spaces
                  </Heading>
                  <DynamicTable
                    label="Selected spaces"
                    rowsPerPage={PAGE}
                    head={{ cells: [{ key: 'project', content: 'Space' }] }}
                    rows={ids.map((id) => ({
                      key: id,
                      cells: [{ content: <Text>{label(id)}</Text> }],
                    }))}
                  />
                </>
              )}
              {step === 2 && (
                <>
                  <Heading as="h2" size="small">
                    Add Agent Prompts to screens
                  </Heading>
                  <Text>
                    Choose the work types that show the Agent Prompts field in each space.
                  </Text>
                  {ids.length > 1 && bulkOptions.length > 0 && (
                    <Stack space="space.050">
                      <Label labelFor="bulk-types">Set all selected spaces to</Label>
                      <Select
                        inputId="bulk-types"
                        isMulti
                        isSearchable
                        isDisabled={busy}
                        placeholder="Choose work types"
                        options={bulkOptions}
                        value={bulkOptions.filter((o) => bulk.includes(o.value))}
                        onChange={(value: { value: string }[] | null) =>
                          setBulk((value ?? []).map((o) => o.value))
                        }
                      />
                      <Inline>
                        <Button
                          isDisabled={busy || !bulk.length}
                          onClick={() => {
                            const next = Object.fromEntries(
                              ids
                                .filter((id) => screenOptions[id])
                                .map((id) => [
                                  id,
                                  bulk.filter((t) => screenOptions[id]!.some((o) => o.id === t)),
                                ]),
                            );
                            setScreenChoice((c) => ({ ...c, ...next }));
                            setBulkApplied(bulk);
                            // Only the spaces whose choice changes lose their review.
                            const same = (a: string[], b: string[]) =>
                              a.length === b.length &&
                              [...a].sort().every((t, i) => t === [...b].sort()[i]);
                            const changed = Object.keys(next).filter(
                              (id) => !same(screenChoice[id] ?? [], next[id] ?? []),
                            );
                            if (changed.length) dropPlans(changed);
                          }}
                        >
                          Apply to all
                        </Button>
                      </Inline>
                      <Text size="small" color="color.text.subtlest">
                        Each space gets the chosen types it has. You can still change a space below.
                      </Text>
                    </Stack>
                  )}
                  {pageOf(ids, page).map((id) => {
                    // Every listed space has its work types: Next opens this step only once they
                    // are read. The prompt type is never offered for its own screens.
                    const offered = screenOptions[id] ?? [];
                    const options = offered
                      .filter((t) => mode !== 'existing' || t.id !== type)
                      .map((t) => ({ value: t.id, label: t.name }));
                    const chosen = options.filter((o) =>
                      (screenChoice[id] ?? []).includes(o.value),
                    );
                    const saved = (savedTypes[id] ?? []).filter(
                      (t) => mode !== 'existing' || t !== type,
                    );
                    const missing = bulkApplied.filter((t) => !offered.some((o) => o.id === t));
                    const notes = [
                      [...chosen.map((o) => o.value)].sort().join() !== [...saved].sort().join()
                        ? `Was: ${saved.map(typeName).join(', ') || 'none'}`
                        : '',
                      missing.length
                        ? `${missing.map(typeName).join(', ')} ${missing.length === 1 ? 'isn’t' : 'aren’t'} in this space`
                        : '',
                    ].filter(Boolean);
                    return (
                      <Stack key={id} space="space.050">
                        <Label
                          labelFor={`screen-types-${id}`}
                        >{`Work types for ${label(id)}`}</Label>
                        <Select
                          inputId={`screen-types-${id}`}
                          isMulti
                          isSearchable
                          isDisabled={busy}
                          placeholder="No work types"
                          options={options}
                          value={chosen}
                          onChange={(value: { value: string }[] | null) => {
                            setScreenChoice((c) => ({
                              ...c,
                              [id]: (value ?? []).map((o) => o.value),
                            }));
                            dropPlans([id]);
                          }}
                        />
                        {notes.length > 0 && (
                          <Text size="small" color="color.text.subtlest">
                            {notes.join(' · ')}
                          </Text>
                        )}
                      </Stack>
                    );
                  })}
                  {pager}
                </>
              )}
              {step === 3 && (
                <>
                  {team ? (
                    <Heading as="h2" size="small">
                      {mode === 'unlink' ? 'Remove setup?' : 'Confirm changes'}
                    </Heading>
                  ) : mode === 'unlink' ? (
                    <Text>Remove setup from the selected spaces.</Text>
                  ) : null}
                  {mode !== 'unlink' && (
                    <Inline space="space.400" shouldWrap>
                      {!team && (
                        <Stack space="space.025">
                          <Text size="small" color="color.text.subtlest">
                            Prompt work type
                          </Text>
                          <Text>
                            {mode === 'create'
                              ? `${name.trim()} (new)`
                              : (catalog.types.find((t) => t.id === type)?.name ?? '')}
                          </Text>
                          <Text size="small" color="color.text.subtlest">
                            Every work item of this type can be selected as a prompt.
                          </Text>
                        </Stack>
                      )}
                      <Stack space="space.025">
                        <Text size="small" color="color.text.subtlest">
                          Reload after saving
                        </Text>
                        <Text>
                          {reloadAfterSave === 'keep'
                            ? reloadOptions[0]!.label
                            : reloadAfterSave === 'on'
                              ? 'On'
                              : 'Off'}
                        </Text>
                      </Stack>
                    </Inline>
                  )}
                  {!team && (
                    <Heading as="h2" size="small">
                      Changes
                    </Heading>
                  )}
                  {plans.length > 0 &&
                    pageOf(ids, page).map((id) => {
                      const p = plans.find((plan) => plan.id === id);
                      const lines = p?.value ? changes(p.value, typeName) : [];
                      return (
                        <Stack key={id} space="space.075">
                          <Text weight="semibold">{label(id)}</Text>
                          {p?.blocked ? (
                            <Text color="color.text.danger">{`Blocked: ${p.blocked}`}</Text>
                          ) : p?.error ? (
                            <Text color="color.text.danger">{`Could not be reviewed: ${p.error}`}</Text>
                          ) : mode === 'unlink' && p?.value && !removes(p.value) ? (
                            <Text color="color.text.subtlest">
                              No setup to remove; this space is left out.
                            </Text>
                          ) : lines.length ? (
                            lines.map((line, i) => (
                              <Inline key={i} space="space.100" alignBlock="center">
                                <Box xcss={badge}>
                                  <Lozenge appearance={appearance[line.op]}>{line.op}</Lozenge>
                                </Box>
                                <Text>{line.text}</Text>
                              </Inline>
                            ))
                          ) : (
                            <Text color="color.text.subtlest">No changes</Text>
                          )}
                        </Stack>
                      );
                    })}
                  {plans.length > 0 && pager}
                  {shared.length > 0 && (
                    <>
                      <Heading as="h2" size="small">
                        Shared scheme changes
                      </Heading>
                      {shared.map((scheme) => (
                        <Text key={scheme.id}>
                          {scheme.name} · {scheme.projectIds.length} spaces ·{' '}
                          {scheme.projectIds.filter((id) => ids.includes(id)).length} selected ·{' '}
                          {scheme.projectIds.filter((id) => !ids.includes(id)).length} additional
                          spaces affected
                        </Text>
                      ))}
                      <Text>
                        The prompt type will become available in every listed space. Agent Prompts
                        configuration changes only for your selected spaces. Each shared scheme is
                        updated once.
                      </Text>
                      <DynamicTable
                        label="Shared scheme impact"
                        rowsPerPage={PAGE}
                        head={{
                          cells: [
                            { key: 'scheme', content: 'Scheme' },
                            { key: 'project', content: 'Affected space' },
                            { key: 'effect', content: 'Change' },
                          ],
                        }}
                        rows={shared.flatMap((scheme) =>
                          scheme.projectIds.map((id) => ({
                            key: `${scheme.id}-${id}`,
                            cells: [
                              { content: <Text>{scheme.name}</Text> },
                              { content: <Text>{affectedLabel(scheme, id)}</Text> },
                              {
                                content: (
                                  <Text>
                                    {ids.includes(id)
                                      ? 'Type available + app configuration'
                                      : 'Type available only'}
                                  </Text>
                                ),
                              },
                            ],
                          })),
                        )}
                      />
                      <Checkbox
                        label="I approve the shared scheme changes for all listed affected spaces."
                        isChecked={sharedAck}
                        isDisabled={busy}
                        onChange={(e) => setSharedAck(e.target.checked === true)}
                      />
                    </>
                  )}
                  {sharedScreens.length > 0 && (
                    <>
                      <Heading as="h2" size="small">
                        Shared screen impact
                      </Heading>
                      <Text>
                        These screens are used by more than one space, so the change shows in every
                        listed space.
                      </Text>
                      <DynamicTable
                        label="Shared screen impact"
                        rowsPerPage={PAGE}
                        head={{
                          cells: [
                            { key: 'screen', content: 'Screen' },
                            { key: 'project', content: 'Affected space' },
                            { key: 'effect', content: 'Change' },
                          ],
                        }}
                        rows={sharedScreens.flatMap(({ change, spaces }) =>
                          spaces.map((space) => ({
                            key: `${change.screen.id}-${change.field}-${change.action}-${space.id}`,
                            cells: [
                              { content: <Text>{change.screen.name}</Text> },
                              {
                                content: (
                                  <Text>
                                    {space.key
                                      ? `${space.key}${space.name ? ` — ${space.name}` : ''}`
                                      : `Space ID ${space.id}`}
                                  </Text>
                                ),
                              },
                              { content: <Text>{screenEffect(change)}</Text> },
                            ],
                          })),
                        )}
                      />
                      <Checkbox
                        label="I approve the shared screen changes for all listed affected spaces."
                        isChecked={screenAck}
                        isDisabled={busy}
                        onChange={(e) => setScreenAck(e.target.checked === true)}
                      />
                    </>
                  )}
                  {(blocked || failed) && (
                    <>
                      <Text>
                        {`${blocked ? `Resolve ${kept.length ? 'or exclude ' : ''}blocked spaces before applying. ` : ''}${failed ? `Review changes tries the spaces that could not be reviewed again${kept.length ? ', or exclude them' : ''}. ` : ''}No changes have been made.`}
                      </Text>
                      {/* Excluding every space would leave nothing to configure. */}
                      {kept.length > 0 && (
                        <Button
                          isDisabled={busy}
                          onClick={() => {
                            setIds(kept);
                            setPage(0);
                            // The kept spaces are reviewed again against the smaller selection.
                            clearReview();
                            void run(async () => {
                              await review(kept);
                            });
                          }}
                        >
                          {blocked && failed
                            ? 'Exclude blocked and unreviewed spaces'
                            : blocked
                              ? 'Exclude blocked spaces'
                              : 'Exclude unreviewed spaces'}
                        </Button>
                      )}
                    </>
                  )}
                  {reviewed && !ready && (
                    <Text>None of the selected spaces has setup to remove.</Text>
                  )}
                  {ready && (
                    <Text size="small" color="color.text.subtlest">
                      {plans.some((p) => p.value?.old && p.value.old !== p.value.type) &&
                      mode !== 'unlink'
                        ? 'Prompts of the old type stay where they’re already selected but can’t be added again. '
                        : ''}
                      {team
                        ? `${mode === 'unlink' ? 'Work items keep the prompts already selected on them. ' : ''}Only the app’s own settings change. Nothing in these spaces’ Jira settings changes: fields, layouts, work types and work items stay as they are. `
                        : 'Nothing else changes: work items, descriptions and workflows stay as they are. '}
                      Spaces are updated one at a time; if something interrupts, you can pick up
                      where it stopped.
                    </Text>
                  )}
                </>
              )}
            </>
          )}
          {(active || uncertain || done) && (
            <>
              {record && (
                <>
                  <Heading as="h2" size="small">
                    {record.data.status === 'complete'
                      ? 'Configuration complete'
                      : record.data.status === 'stopped'
                        ? 'Configuration ended'
                        : 'Saved progress'}
                  </Heading>
                  <Text>
                    {record.data.input.unlink
                      ? `Setup removed from ${record.data.index} of ${record.data.entries.length} spaces.`
                      : `${record.data.index} of ${record.data.entries.length} spaces configured.`}
                  </Text>
                  {record.data.input.name && record.data.type && (
                    <Text>
                      Created work type: {record.data.input.name}. Use it when setting up more
                      spaces.
                    </Text>
                  )}
                  <DynamicTable
                    label="Configuration results"
                    rowsPerPage={5}
                    head={{
                      cells: [
                        { key: 'project', content: 'Space' },
                        { key: 'status', content: 'Result' },
                      ],
                    }}
                    rows={record.data.entries.map((e, i) => ({
                      key: e.projectId,
                      cells: [
                        { content: <Text>{label(e.projectId)}</Text> },
                        {
                          content: (
                            <Text>
                              {e.status === 'done'
                                ? record.data.input.unlink
                                  ? 'Setup removed'
                                  : 'Configured'
                                : e.projectId === record.data.inspectProject ||
                                    // After a lost response the last record read may predate
                                    // the space's step.
                                    (i === record.data.index &&
                                      (['running', 'attention'].includes(record.data.status) ||
                                        (uncertain && !busy)))
                                  ? 'Outcome needs inspection'
                                  : e.remaining
                                    ? `${e.applied ?? 0} of ${(e.applied ?? 0) + e.remaining.length} screen changes made`
                                    : // A run too large to continue keeps only the count.
                                      e.applied
                                      ? `${e.applied} screen changes made`
                                      : 'Not yet configured'}
                            </Text>
                          ),
                        },
                      ],
                    }))}
                  />
                  {record.data.message && <Text>{record.data.message}</Text>}
                </>
              )}
              {/* Like the footer buttons, a pressed body button shows that it is working and
                  stays mounted and enabled, so it keeps keyboard focus. */}
              {!done && (
                <LoadingButton
                  isLoading={loading('check')}
                  isDisabled={held('check')}
                  onClick={() =>
                    void run(async () => {
                      setChecking(true);
                      try {
                        await observe();
                      } finally {
                        setChecking(false);
                      }
                    }, 'check')
                  }
                >
                  Check saved progress
                </LoadingButton>
              )}
              {(!uncertain || loading('continue')) && ownRun && record?.data.status === 'ready' && (
                <LoadingButton
                  isLoading={loading('continue')}
                  isDisabled={held('continue')}
                  onClick={() =>
                    void run(async () => {
                      setUncertain(true);
                      await advance(record);
                      setUncertain(false);
                    }, 'continue')
                  }
                >
                  Continue reviewed changes
                </LoadingButton>
              )}
              {active &&
                (!uncertain || loading('release')) &&
                (!ownRun || record.data.status !== 'ready') && (
                  <>
                    <Text>
                      Only the page that started this configuration can continue its changes. If it
                      was closed or reloaded, or its administrator is unavailable, inspect the saved
                      results and any affected space in Jira before releasing the abandoned
                      configuration. An uncertain or in-flight step requires a two-minute wait;
                      releasing it cannot stop a delayed Jira request. Completed changes and space
                      recovery records are kept.
                    </Text>
                    <Checkbox
                      label="I confirmed this configuration is abandoned and inspected its affected Jira changes."
                      isChecked={abandonedAck}
                      isDisabled={busy}
                      onChange={(event) => setAbandonedAck(event.target.checked === true)}
                    />
                    <LoadingButton
                      isLoading={loading('release')}
                      isDisabled={held('release') || !abandonedAck}
                      onClick={() =>
                        void run(async () => {
                          setAttempted(true);
                          setUncertain(true);
                          setRecord(
                            await call<BatchRecord>('configuration-stop', {
                              id: record.data.id,
                              revision: record.revision,
                              key: runKeys.get(record.data.id),
                              acknowledged: abandonedAck,
                            }),
                          );
                          setUncertain(false);
                          setAbandonedAck(false);
                        }, 'release')
                      }
                    >
                      Release abandoned configuration
                    </LoadingButton>
                  </>
                )}
            </>
          )}
          {/* Mounted empty, so progress and outcomes such as a lost response are announced. */}
          <Box role="status">
            {busy && (
              <Inline space="space.100" alignBlock="center">
                <Spinner size="small" label="Configuration in progress" />
                <Text>
                  {!catalog
                    ? 'Loading configuration…'
                    : applying
                      ? 'Applying reviewed configuration…'
                      : 'Checking configuration…'}
                  {progress && progress.total > 1
                    ? ` ${progress.done} of ${progress.total} spaces`
                    : ''}
                </Text>
              </Inline>
            )}
            {message && <Text>{message}</Text>}
          </Box>
          {busy && (
            <Stack space="space.100">
              {progress && progress.total > 1 && (
                <ProgressBar
                  value={progress.done / progress.total}
                  ariaLabel={`${progress.done} of ${progress.total} spaces`}
                />
              )}
              {applying && (
                <SectionMessage appearance="warning">
                  <Text>
                    Keep this page open until the changes finish. If you reload or leave, the
                    remaining spaces wait until an administrator releases the configuration;
                    completed changes are kept.
                  </Text>
                </SectionMessage>
              )}
            </Stack>
          )}
        </Stack>
      </ModalBody>
      <ModalFooter>
        {catalog && !active && !uncertain && !done && step > 1 && (
          <Button
            // Mounted again once the Review step has loaded, so it starts there, never at Apply,
            // and after a Back press that opens Work types, so focus stays on it.
            key={`${step === 3 && !busy ? 'back-review' : 'back'}-${back.count}`}
            autoFocus={(step === 3 && !busy) || (step === 2 && back.to === 2)}
            isDisabled={busy}
            onClick={() => {
              const to = step === 3 && mode !== 'unlink' && !team ? 2 : 1;
              setPage(0);
              setStep(to);
              // Prompt type has no Back, so focus moves to its primary button there.
              setBack((b) => ({ count: b.count + 1, to }));
              // A team-managed space's removal review is not its configuration review.
              if (team && mode === 'unlink') {
                setMode('existing');
                clearReview();
              }
            }}
          >
            Back
          </Button>
        )}
        {catalog &&
          team &&
          !active &&
          !uncertain &&
          !done &&
          step === 1 &&
          ids.some((id) => savedPrompt[id]) && (
            <LoadingButton
              appearance="subtle"
              isLoading={loading('remove-setup')}
              isDisabled={held('remove-setup')}
              onClick={() => {
                setMode('unlink');
                goTo(3, 'unlink', 'remove-setup');
              }}
            >
              Remove setup…
            </LoadingButton>
          )}
        <Button
          // Applying hides the pressed button, so focus moves here once the run has finished.
          key={done && !busy ? 'done' : 'close'}
          autoFocus={done && !busy}
          isDisabled={busy}
          onClick={() => onClose(attempted)}
        >
          {done ? 'Done' : active || uncertain ? 'Close' : 'Cancel'}
        </Button>
        {catalog &&
          !active &&
          !uncertain &&
          !done &&
          (team ? (
            step === 1 && optionsFailed ? (
              <LoadingButton
                key={`primary-${back.count}`}
                autoFocus={step === 1 && back.to === 1}
                appearance="primary"
                isLoading={loading('primary')}
                isDisabled={held('primary')}
                onClick={() =>
                  void run(async () => {
                    await readOptions(ids.filter((id) => !promptOptions[id]));
                  }, 'primary')
                }
              >
                Read work types again
              </LoadingButton>
            ) : step === 1 || !reviewed ? (
              <LoadingButton
                key={`primary-${back.count}`}
                autoFocus={step === 1 && back.to === 1}
                appearance="primary"
                isLoading={loading('primary')}
                isDisabled={
                  held('primary') || missingPrompt || ids.some((id) => !promptOptions[id])
                }
                onClick={() => goTo(3)}
              >
                Review changes
              </LoadingButton>
            ) : (
              ready && (
                <LoadingButton
                  key="apply"
                  appearance={mode === 'unlink' ? 'danger' : 'primary'}
                  isLoading={loading('apply')}
                  isDisabled={held('apply')}
                  onClick={() => void run(apply, 'apply')}
                >
                  {mode === 'unlink' ? 'Remove setup' : 'Save changes'}
                </LoadingButton>
              )
            )
          ) : step === 1 ? (
            <LoadingButton
              key={`primary-${back.count}`}
              autoFocus={step === 1 && back.to === 1}
              appearance="primary"
              isLoading={loading('primary')}
              isDisabled={
                held('primary') ||
                !ids.length ||
                (mode !== 'unlink' &&
                  (!catalog.typesAvailable ||
                    (mode === 'existing' ? !type : mode === 'create' ? !name.trim() : false)))
              }
              onClick={() => goTo(mode === 'unlink' ? 3 : 2)}
            >
              {mode === 'unlink' ? 'Review changes' : 'Next'}
            </LoadingButton>
          ) : step === 2 || !reviewed ? (
            // On the Review step it reviews again the spaces that were blocked or not reviewed.
            <LoadingButton
              key={`primary-${back.count}`}
              appearance="primary"
              isLoading={loading('primary')}
              isDisabled={held('primary') || missingPrompt}
              onClick={() => goTo(3)}
            >
              Review changes
            </LoadingButton>
          ) : (
            ready && (
              <LoadingButton
                key="apply"
                appearance="primary"
                isLoading={loading('apply')}
                isDisabled={
                  held('apply') ||
                  (shared.length > 0 && !sharedAck) ||
                  (sharedScreens.length > 0 && !screenAck)
                }
                onClick={() => void run(apply, 'apply')}
              >
                Apply changes
              </LoadingButton>
            )
          ))}
      </ModalFooter>
    </Modal>
  );
}
