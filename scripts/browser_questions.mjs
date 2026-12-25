// Browser check of live Hermes activity and agent questions, against tests/questions_browser_server.py.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
const base = process.env.STUDIO_TEST_URL || 'http://127.0.0.1:3012';
const shots = process.env.SHOTS_DIR;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const shot = async (name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: false }); };
  const call = async (path, data, headers = {}) => {
    const response = await page.request.post(base + '/api' + path, { data, headers: { 'X-Studio-Request': '1', ...headers } });
    assert.ok(response.ok(), path + ' ' + response.status() + ' ' + await response.text());
    return response.json();
  };

  await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
  await page.goto(base);
  await page.getByLabel('Mot de passe de l’application').fill('browser-test-password-12345');
  await page.getByRole('button', { name: 'Ouvrir mon espace' }).click();
  await page.getByRole('heading', { name: 'Les projets prennent vie.' }).waitFor();
  const connection = await call('/connections', { name: 'Double Hermes', agent_url: 'http://hermes:8642', dashboard_url: 'http://hermes-dashboard:9120' });
  const developer = await call('/agents', { name: 'Développeur', profile: 'developer', connection_id: connection.id });
  const tester = await call('/agents', { name: 'Testeur', profile: 'tester', connection_id: connection.id });
  const project = await call('/projects', { name: 'site1', path: '/opt/data/agent-studio/projects/site1' });
  const launch = async (name, step) => {
    const w = await call('/workflows', { name, steps: [{ id: 'build', name: 'Construire', agent_id: developer.id, instructions: 'Construire le menu.', ...step }] });
    const v = await call('/workflows/' + w.id + '/publish');
    return { workflow: w, execution: await call('/versions/' + v.id + '/launch', { project_ids: [project.id] }, { 'Idempotency-Key': 'k-' + w.id }) };
  };

  // 1. Agent test: live activity, a question, a manual answer, continuation, reload.
  await page.reload();
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  await page.locator('article', { hasText: 'Développeur' }).getByRole('button', { name: 'Tester' }).click();
  await page.getByLabel('Informations en entrée').fill('Vérifie le menu accordéon.');
  await page.getByRole('button', { name: 'Lancer le test' }).click();
  await page.getByText('Hermes : « Accordéon correct. Maintenant le mobile. »').waitFor({ timeout: 15000 });
  await page.locator('.activity', { hasText: 'mcp__terminal · Résultat' }).locator('pre').waitFor({ timeout: 15000 });
  const card = page.locator('.question-card');
  await card.getByText('Quelle couleur pour le menu ?').waitFor({ timeout: 15000 });
  await card.getByText('En attente de votre réponse.').waitFor();
  const modalText = await page.locator('#modal').innerText();
  assert.ok(!modalText.includes('PENSÉE PRIVÉE') && !modalText.includes('sk-abcdef') && !modalText.includes('STUDIO_QUESTION'), 'private traces and raw blocks stay hidden');
  const toolArguments = page.locator('.activity', { hasText: 'mcp__terminal · Arguments' }).locator('pre');
  await toolArguments.waitFor();
  assert.match(await toolArguments.innerText(), /\[masqué\]/);
  await shot('test-question');
  await card.getByRole('button', { name: 'Bleu' }).click();
  const send = card.getByRole('button', { name: 'Envoyer la réponse' });
  await send.dblclick();
  await page.locator('.question-card.is-answered').getByText('Bleu', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText('Menu bleu appliqué sur desktop et mobile.').waitFor({ timeout: 20000 });
  await shot('test-answered');
  const tests = await (await page.request.get(base + '/api/agents/' + developer.id + '/tests')).json();
  assert.equal(tests[0].steps.length, 2, 'one continuation only, despite the double click');
  await page.reload();
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  await page.locator('article', { hasText: 'Développeur' }).getByRole('button', { name: 'Tester' }).click();
  await page.locator('.question-card.is-answered').getByText('Réponse envoyée', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Fermer', exact: true }).click();

  // 2. A question mark in a message or a vision tool does not ask anything.
  await page.locator('article', { hasText: 'Testeur' }).getByRole('button', { name: 'Tester' }).click();
  await page.getByLabel('Informations en entrée').fill('Analyse la capture CAPTURE-VISION.');
  await page.getByRole('button', { name: 'Lancer le test' }).click();
  await page.getByText('FAQ : Comment réserver ? Par téléphone.').waitFor({ timeout: 20000 });
  assert.equal(await page.locator('.question-card').count(), 0);
  await page.getByRole('button', { name: 'Fermer', exact: true }).click();

  // 3. Workflow answered by a person; the draft survives refreshes.
  const human = await launch('Menu (personne)', {});
  await page.goto(base + '/#executions/' + human.execution.id);
  const question = page.locator('.question-card').first();
  await question.getByText('En attente de votre réponse.').waitFor({ timeout: 20000 });
  await page.locator('.toolbar .badge.waiting_answer').waitFor();
  await question.locator('textarea').fill('Vert, comme la charte.');
  await page.waitForTimeout(6000);
  assert.equal(await page.locator('.question-card textarea').first().inputValue(), 'Vert, comme la charte.', 'the reply survives a refresh');
  await shot('execution-question');
  await page.locator('.question-card').first().getByRole('button', { name: 'Envoyer la réponse' }).click();
  await page.locator('.toolbar .badge.completed').waitFor({ timeout: 30000 });
  await page.locator('.activity', { hasText: 'Réponse envoyée par une personne' }).waitFor();
  await page.locator('.activity', { hasText: 'Reprise dans la même session Hermes' }).waitFor();
  await shot('execution-human-done');

  // 4. Workflow answered by the selected agent.
  const routed = await launch('Menu (agent)', { question_mode: 'agent', question_agent_id: tester.id });
  await page.goto(base + '/#executions/' + routed.execution.id);
  await page.locator('.question-card.is-answered').getByText('Réponse de l’agent « Testeur »', { exact: false }).waitFor({ timeout: 30000 });
  await page.locator('.toolbar .badge.completed').waitFor({ timeout: 30000 });
  await page.locator('.activity', { hasText: 'Question transmise à un agent · Testeur' }).waitFor();
  await shot('execution-agent-done');

  // 5. The responder fails: the question comes back to a person, who answers.
  const failing = await launch('Menu (échec répondant)', { question_mode: 'agent', question_agent_id: tester.id, instructions: 'Construire le menu. ÉCHEC-RÉPONDANT' });
  await page.goto(base + '/#executions/' + failing.execution.id);
  await page.locator('.question-failure').waitFor({ timeout: 30000 });
  assert.match(await page.locator('.question-failure').innerText(), /Testeur.*n’a pas pu répondre/);
  await shot('execution-responder-failed');
  await page.locator('.question-card textarea').first().fill('Bleu.');
  await page.locator('.question-card').first().getByRole('button', { name: 'Envoyer la réponse' }).click();
  await page.locator('.toolbar .badge.completed').waitFor({ timeout: 30000 });

  // 6. Editor: the routing setting, its validation and the execution view.
  await page.goto(base + '/editor#/workflows/' + human.workflow.id);
  await page.locator('.react-flow__node').filter({ hasText: 'Construire' }).first().click();
  const routing = page.getByRole('group', { name: 'Qui répond aux questions ?' });
  await routing.waitFor();
  assert.ok(await routing.getByLabel(/Une personne dans l’interface/).isChecked(), 'existing steps default to a person');
  await routing.getByLabel(/Un autre agent/).check();
  const responders = await page.getByLabel('Agent qui répond').locator('option').allTextContents();
  assert.ok(responders.includes('Testeur') && !responders.includes('Développeur'), 'an agent cannot answer itself');
  await page.getByText('Obligatoire pour publier.').waitFor();
  await page.getByLabel('Agent qui répond').selectOption({ label: 'Testeur' });
  await shot('editor-routing');
  await page.goto(base + '/editor#/workflows/' + routed.workflow.id + '?execution=' + routed.execution.id);
  await page.reload();
  await page.getByTestId('snapshot-banner').waitFor({ timeout: 15000 });
  await page.locator('.react-flow__node').filter({ hasText: 'Construire' }).first().click();
  await page.getByTestId('question').getByText('Réponse de l’agent « Testeur »', { exact: false }).waitFor({ timeout: 15000 });
  await page.getByTestId('activity').getByText('Hermes : « Réponse reçue, je reprends le travail. »', { exact: false }).waitFor();
  await shot('editor-runs');
  assert.deepEqual(errors, []);
  console.log('browser_questions: ok');
} finally {
  await browser.close();
}
