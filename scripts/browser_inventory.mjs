// Read-only Hermes integration QA; only Studio discovery/cache records are updated.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const config=Object.fromEntries(fs.readFileSync('.env','utf8').split('\n').filter(s=>s && !s.startsWith('#')).map(s=>{
  const index=s.indexOf('=');return [s.slice(0,index),s.slice(index+1)];
}));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({baseURL:process.env.STUDIO_TEST_URL || 'http://127.0.0.1:3010',viewport:{width:1440,height:1000}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
  await page.goto(process.env.STUDIO_TEST_URL || 'http://127.0.0.1:3010');
  await page.getByLabel('Mot de passe de l’application').fill(config.STUDIO_PASSWORD);
  await page.getByRole('button',{name:'Ouvrir mon espace'}).click();
  await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  await page.getByRole('link',{name:'Agents',exact:true}).click();
  await page.locator('#content .card h3').first().waitFor();
  const state=await (await page.request.get('/api/state')).json();
  const agent=state.agents.find(a=>a.profile==='default' && !a.archived_at);
  assert.ok(agent,'Configured default profile must be visible automatically');
  const card=page.locator('#content .card').filter({has:page.getByRole('heading',{name:agent.name,exact:true})}).first();
  const remoteModel=JSON.parse(agent.hermes_metadata_json).model;
  if(remoteModel) await card.getByText(remoteModel,{exact:true}).waitFor();
  await card.getByRole('button',{name:'Configurer →'}).click();
  const instructions=page.getByLabel('Instructions du profil · SOUL.md');
  await instructions.waitFor();
  const soul=await (await page.request.get('/api/agents/'+agent.id+'/instructions')).json();
  assert.equal(await instructions.inputValue(),soul.content);
  await page.getByRole('button',{name:'Fermer',exact:true}).click();
  await page.getByRole('link',{name:'Skills',exact:true}).click();
  await page.locator('#skill-catalog .card h3').first().waitFor();
  const catalog=await (await page.request.get('/api/agents/'+agent.id+'/skills')).json();
  assert.equal(await page.locator('#skill-catalog .card').count(),catalog.length);
  await page.getByRole('button',{name:'Créer une compétence',exact:true}).click();
  await page.getByLabel('Nom technique').fill('apercu-sans-enregistrement');
  await page.getByLabel('Description courte').fill('Relit les textes en français.');
  await page.getByLabel('Instructions Markdown (sans en-tête YAML)').fill('# Relecture\n\nCorriger les fautes sans changer le sens.');
  await page.getByRole('button',{name:'Aperçu du SKILL.md',exact:true}).click();
  assert.ok((await page.locator('#custom-skill-preview').textContent()).includes('apercu-sans-enregistrement'));
  assert.equal(await page.locator('#custom-skill-form').evaluate(form=>form.checkValidity()),true);
  await page.getByRole('button',{name:'Fermer',exact:true}).click();
  assert.equal(await page.locator('#skill-catalog .card').count(),catalog.length);
  await page.getByRole('searchbox',{name:'Rechercher une compétence'}).fill(catalog[0].name);
  await page.locator('#skill-catalog .card:visible').first().waitFor();
  assert.ok(await page.locator('#skill-catalog .card:visible h3').allTextContents().then(names=>names.includes(catalog[0].name)));
  await page.getByRole('searchbox',{name:'Rechercher une compétence'}).fill('');
  fs.mkdirSync('/tmp/agent-studio-qa',{recursive:true});
  await page.screenshot({path:'/tmp/agent-studio-qa/live-skills.png'});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
  console.log('Live inventory QA passed:',state.agents.length,'associated profile(s),',catalog.length,'skills; authoritative SOUL, search and mobile layout verified. No remote mutation.');
} finally {
  await browser.close();
}
