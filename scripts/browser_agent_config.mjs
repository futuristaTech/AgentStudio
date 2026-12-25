// LIVE=1 only inspects the real profile. Changes run against the isolated double.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const live=process.env.LIVE==='1', base=process.env.STUDIO_TEST_URL || (live ? 'http://127.0.0.1:3010' : 'http://127.0.0.1:3012');
const env=live ? Object.fromEntries(fs.readFileSync('.env','utf8').split('\n').filter(s=>s && !s.startsWith('#')).map(s=>{const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)];})) : {};
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}}), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
  await page.goto(base);
  await page.getByLabel('Mot de passe de l’application').fill(live ? env.STUDIO_PASSWORD : 'browser-test-password-12345');
  await page.getByRole('button',{name:'Ouvrir mon espace'}).click();
  await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  const state=await (await page.request.get(base+'/api/state')).json();
  if(!live && !state.connections.length) {
    assert.equal((await page.request.post(base+'/api/connections',{headers:{'X-Studio-Request':'1'},data:{name:'Agent QA',agent_url:'http://hermes:8642',dashboard_url:'http://backend:9119'}})).status(),200);
    await page.reload();await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  }
  await page.getByRole('link',{name:'Agents',exact:true}).click();
  await page.getByRole('button',{name:'Configurer →',exact:true}).first().click();
  const picker=page.getByLabel('Modèle de l’agent',{exact:true});
  await picker.waitFor();
  assert.ok(await picker.locator('option').count()>0);
  await page.locator('.agent-skill-picker summary').click();
  const checkbox=page.locator('#agent-skills-form input[name="selected_skill"]:enabled').first();
  await checkbox.waitFor();
  const bulkInputs=page.locator('#agent-skills-form input[name="selected_skill"]');
  const bulkOriginal=await bulkInputs.evaluateAll(inputs=>inputs.map(input=>input.checked));
  await page.getByRole('searchbox',{name:'Filtrer les compétences du profil',exact:true}).fill('masquer-toutes-les-competences-qa');
  await page.getByRole('button',{name:'Tout sélectionner',exact:true}).click();
  assert.equal(await page.locator('#agent-skills-form input[name="selected_skill"]:enabled:not(:checked)').count(),0);
  await page.getByRole('button',{name:'Tout désélectionner',exact:true}).click();
  assert.equal(await page.locator('#agent-skills-form input[name="selected_skill"]:enabled:checked').count(),0);
  await bulkInputs.evaluateAll((inputs,values)=>inputs.forEach((input,index)=>{input.checked=values[index];input.dispatchEvent(new Event('change',{bubbles:true}));}),bulkOriginal);
  await page.getByRole('searchbox',{name:'Filtrer les compétences du profil',exact:true}).fill('');
  const count=await page.locator('#agent-skills-form input[name="selected_skill"]').count();
  await page.getByRole('searchbox',{name:'Filtrer les compétences du profil',exact:true}).fill('qa-competence-absente-123');
  assert.equal(await page.locator('.agent-skill-option:visible').count(),0);
  await page.getByRole('searchbox',{name:'Filtrer les compétences du profil',exact:true}).fill('');
  assert.equal(await page.locator('.agent-skill-option:visible').count(),count);
  if(!live) {
    await picker.selectOption('second-model');
    await page.getByRole('button',{name:'Enregistrer le modèle',exact:true}).click();
    await page.locator('#toast').filter({hasText:'second-model'}).waitFor();
    await checkbox.uncheck();
    await page.getByRole('button',{name:'Enregistrer les compétences',exact:true}).click();
    await page.locator('#toast').filter({hasText:'Compétences enregistrées et vérifiées'}).waitFor();
    await page.getByRole('button',{name:'Fermer',exact:true}).click();
    await page.getByRole('button',{name:'Configurer →',exact:true}).first().click();
    await picker.waitFor();assert.equal(await picker.inputValue(),'second-model');
    await page.locator('.agent-skill-picker summary').click();
    assert.equal(await checkbox.isChecked(),false);
    await checkbox.check();
    await page.getByRole('button',{name:'Enregistrer les compétences',exact:true}).click();
    await page.locator('#toast').filter({hasText:'Compétences enregistrées et vérifiées'}).waitFor();
  }
  await page.getByLabel('Instructions du profil · SOUL.md').waitFor();
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  fs.mkdirSync('/tmp/agent-studio-qa',{recursive:true});
  await page.screenshot({path:'/tmp/agent-studio-qa/'+(live ? 'live-agent-config' : 'agent-config')+'.png'});
  assert.deepEqual(errors,[]);
  console.log(live ? 'Live agent dropdown QA passed: native models and skills, search, instructions and mobile. No remote mutation.' : 'Agent dropdown QA passed: native model save, skills disable/reload/re-enable, search, instructions and mobile. Explicit Hermes double.');
} finally {await browser.close();}
