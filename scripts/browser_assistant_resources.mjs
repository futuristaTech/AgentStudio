// Run against the isolated FakeHermes browser fixture, never against a real Hermes instance.
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base=process.env.STUDIO_TEST_URL || 'http://127.0.0.1:3018';
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
  await page.goto(base);
  await page.getByLabel('Mot de passe de l’application').fill('browser-test-password-12345');
  await page.getByRole('button',{name:'Ouvrir mon espace'}).click();
  await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  async function post(path,data) {
    const response=await page.request.post(base+'/api'+path,{headers:{'X-Studio-Request':'1'},data});
    assert.equal(response.status(),200,await response.text());
    return response.json();
  }
  const connection=await post('/connections',{name:'Double navigateur',agent_url:'http://hermes:8642',dashboard_url:'http://backend:9119'});
  const source=await post('/agents',{connection_id:connection.id,profile:'browser-source',name:'Source navigateur'});
  await page.goto(base+'/editor#/nouveau');
  await page.locator('#assistant-input').fill('test-création : créer une expertise spécialisée');
  await page.getByRole('button',{name:'Envoyer',exact:true}).click();
  await page.getByRole('button',{name:'Valider et créer l’agent'}).waitFor();
  const apply=page.getByRole('button',{name:'Appliquer le workflow',exact:true});
  assert.equal(await apply.isDisabled(),true);
  let state=await (await page.request.get(base+'/api/state')).json();
  assert.equal(state.agents.length,1,'aucune création avant validation');
  await page.getByText('Instructions proposées (SOUL.md complet)',{exact:true}).click();
  await page.getByText('Mission spécialisée de test.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Valider et créer l’agent'}).click();
  await page.getByText('Modification approuvée et vérifiée.',{exact:true}).waitFor();
  assert.equal(await apply.isDisabled(),true,'skill manquant après création');
  state=await (await page.request.get(base+'/api/state')).json();
  const created=state.agents.find(a=>a.profile==='browser-expert');
  assert.ok(created);
  await post('/skills/custom',{agent_id:created.id,name:'browser-skill',description:'Skill créé par utilisateur',instructions:'Procédure de test.'});
  await page.getByRole('button',{name:'Revérifier les skills installés'}).click();
  await page.getByText('installé et activé',{exact:false}).waitFor();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Appliquer le workflow'&&!b.disabled));
  await apply.click();
  await page.getByText(/Workflow appliqué au brouillon/).waitFor();
  assert.ok(await page.getByText('Expertise',{exact:true}).count()>0);
  // A new draft proposes an improvement of the original source, with an explicit refusal path.
  await page.evaluate(()=>localStorage.clear());
  await page.goto(base+'/editor#/nouveau');
  await page.getByLabel('Profil qui conçoit le workflow').selectOption(source.id);
  await page.locator('#assistant-input').fill('test-amélioration : vérifier les sources');
  await page.getByRole('button',{name:'Envoyer',exact:true}).click();
  await page.getByRole('button',{name:'Valider les nouvelles instructions'}).waitFor();
  await page.getByText('Instructions actuelles',{exact:true}).click();
  await page.getByRole('button',{name:'Refuser',exact:true}).click();
  await page.getByText('Refusé : demandez une nouvelle proposition.',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Appliquer le workflow',exact:true}).isDisabled(),true);
  const before=await (await page.request.get(base+`/api/agents/${source.id}/instructions`)).json();
  assert.equal(before.content,'','le refus conserve les instructions');
  await page.screenshot({path:'/tmp/hermes-assistant-resources.png',fullPage:true});
  assert.deepEqual(errors,[]);
  console.log('Parcours navigateur validé : création approuvée, skill manuel vérifié, application et refus d’amélioration.');
} finally { await browser.close(); }
