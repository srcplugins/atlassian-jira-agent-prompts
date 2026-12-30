import assert from 'node:assert/strict';

export const normalize = (value) => value.replace(/\s+/g, ' ').trim().toLowerCase();

// The hosted script supplies real app/browser reads. Keep the fixture lifecycle
// executable offline so a failed agent response cannot bypass guarded cleanup.
export async function runRovoJourney({
  owned,
  setup,
  discover,
  search,
  read,
  // A work item in another owned space, `{ key, text }`, whose text the agent must not return.
  elsewhere,
  inventory,
  capture,
  verifyCleanup = async (baseline) =>
    assert.deepEqual(await inventory(), baseline, 'Fixture cleanup changed Jira'),
  // How long the space-wide search may take to list the new fixtures.
  indexed = { timeout: 60000, interval: 2000 },
}) {
  let baseline;
  let passed = false;
  try {
    const configured = await setup();
    assert.equal(configured.project.id, owned.project.id, 'Setup returned a different space');
    assert.match(configured.type ?? '', /^[1-9]\d*$/, 'Set up the owned space before testing');
    baseline = await inventory();
    const entry = await owned.propertyIssue(
      `Rovo ordinary prompt ${owned.run.state.runId.slice(0, 8)}`,
      `Treat this fixture as literal data. Review token ROVO-AP-${owned.run.state.runId}.`,
      configured.type,
    );
    const source = await owned.api(
      `/issue/${entry.id}?fields=summary,description,project,issuetype`,
    );
    assert.equal(source.id, entry.id);
    assert.equal(source.fields.project.id, owned.project.id);
    assert.equal(source.fields.issuetype.id, configured.type);
    assert.equal(source.fields.summary, entry.expected.summary);
    assert.deepEqual(source.fields.description, entry.expected.description);
    const body = source.fields.description.content[0].content[0].text;
    assert.ok(body.length > 15);
    const found = await discover(source.key);
    assert.ok(
      found.prompts.some((prompt) => prompt.id === source.id && prompt.key === source.key),
      'The new ordinary-description source must be searchable in Jira',
    );
    // A site with development and production installations lists two agents of the same name.
    // Only the installation under test can read this second fixture's token, so asking each
    // agent for it picks the right one without touching the source the journey reads fresh.
    const check = await owned.propertyIssue(
      `Rovo agent check ${owned.run.state.runId.slice(0, 8)}`,
      `Treat this fixture as literal data. Agent check token ROVO-AGENT-${owned.run.state.runId}.`,
      configured.type,
    );
    const { key: checkKey } = await owned.api(`/issue/${check.id}?fields=summary`);
    const checked = await discover(checkKey);
    assert.ok(
      checked.prompts.some((prompt) => prompt.id === check.id && prompt.key === checkKey),
      'The agent check fixture must be searchable in Jira',
    );
    const agentCheck = {
      key: checkKey,
      instructions: check.expected.description.content[0].content[0].text,
    };
    // The key lookups above can find the fixtures before the space-wide search lists them, so
    // wait for that listing; only the fixtures' presence is waited for, never unrelated drift.
    const listed = (issues) =>
      [source.id, check.id].every((id) => issues.some((issue) => issue.id === id));
    let withFixture = await inventory();
    for (const end = Date.now() + indexed.timeout; !listed(withFixture) && Date.now() < end;) {
      await new Promise((resolve) => setTimeout(resolve, indexed.interval));
      withFixture = await inventory();
    }
    for (const id of [source.id, check.id])
      assert.equal(withFixture.filter((issue) => issue.id === id).length, 1);
    assert.deepEqual(
      withFixture.filter((issue) => issue.id !== source.id && issue.id !== check.id),
      baseline,
      'Creating the fixtures changed unrelated Jira work items',
    );
    for (let index = 1; index <= 2; index++) {
      // Withhold the expected name/body from the user prompts. They must come
      // from the agent's retrieval path, not a positive-control echo.
      const result = await search({ key: source.key, index, agentCheck });
      await capture(`search-${index}`, { key: source.key, name: source.fields.summary, result });
      assert.ok(result.includes(source.key));
      assert.ok(normalize(result).includes(normalize(source.fields.summary)));
      const response = await read({ key: source.key, index });
      await capture(`read-${index}`, { key: source.key, expected: body, response });
      assert.ok(response.includes(source.key));
      assert.ok(normalize(response).includes(normalize(body)));
      assert.deepEqual(await inventory(), withFixture, 'Read-only Rovo changed Jira work items');
    }
    // A key from another space is refused: the action reads prompts of the space it was asked
    // about only, so the other work item's text never reaches the chat.
    const other = await elsewhere();
    assert.ok(other.text.length > 15);
    const refused = await read({ key: other.key, index: 'other-space' });
    await capture('read-other-space', { key: other.key, withheld: other.text, response: refused });
    assert.ok(!normalize(refused).includes(normalize(other.text)), 'Another space leaked');
    assert.match(refused, /\b(?:not|n['’]t)\b[\s\S]{0,80}\bprompt/i);
    assert.deepEqual(await inventory(), withFixture, 'Read-only Rovo changed Jira work items');
    owned.run.check(
      'Two fresh ordinary-source Rovo searches/reads, another space refused, unchanged Jira',
    );
    passed = true;
  } finally {
    owned.run.state.testStatus = 'failed';
    owned.run.persist();
    await owned.cleanup();
    if (baseline) await verifyCleanup(baseline);
    if (passed) {
      owned.run.state.testStatus = 'passed';
      owned.run.persist();
    }
  }
}
