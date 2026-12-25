// Isolated UI mutation checks; LIVE=1 only reads the deployed Hermes catalogue.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const live=process.env.LIVE==='1';
const base=process.env.STUDIO_TEST_URL || (live ? 'http://127.0.0.1:3010' : 'http://127.0.0.1:3011');
const env=live ? Object.fromEntries(fs.readFileSync('.env','utf8').split('\n').filter(s=>s && !s.startsWith('#')).map(s=>{const n=s.indexOf('=');return [s.slice(0,n),s.slice(n+1)];})) : {};
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}}), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
  await page.goto(base);
  await page.getByLabel('Mot de passe de l’application').fill(live ? env.STUDIO_PASSWORD : 'browser-test-password-12345');
  await page.getByRole('button',{name:'Ouvrir mon espace'}).click();
  await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  let state=await (await page.request.get(base+'/api/state')).json();
  if(!state.connections.length && !live) {
    const r=await page.request.post(base+'/api/connections',{headers:{'X-Studio-Request':'1'},data:{name:'Model QA',agent_url:'http://hermes:8642',dashboard_url:'http://backend:9119'}});
    assert.equal(r.status(),200);
    await page.reload();
    await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
  }
  await page.getByRole('link',{name:'Modèles IA',exact:true}).click();
  await page.getByRole('heading',{name:'Modèles IA',exact:true}).waitFor();
  const picker=page.getByLabel('Modèle et fournisseur');
  await picker.waitFor();
  assert.equal(await page.getByRole('link',{name:'Modèles IA',exact:true}).getAttribute('aria-current'),'page');
  assert.ok(await picker.locator('option').count()>0);
  await page.getByRole('searchbox',{name:'Rechercher un modèle',exact:true}).fill('modele-qa-introuvable-123');
  await page.getByText('Aucun modèle ne correspond à cette recherche.',{exact:true}).waitFor();
  await page.getByRole('searchbox',{name:'Rechercher un modèle',exact:true}).fill('');
  assert.ok(await page.locator('.model-card').count()>0);
  if(live) {
    const failure=page.locator('#model-tests article').filter({hasText:'Ce modèle n’est pas pris en charge par Codex avec ce compte ChatGPT.'});
    if(await failure.count()) {
      await page.getByRole('searchbox',{name:'Rechercher un modèle',exact:true}).fill('gpt-5.5');
      const card=page.locator('.model-card').filter({has:page.getByRole('heading',{name:'gpt-5.5',exact:true})});
      await card.getByText('Échec au dernier test',{exact:true}).waitFor();
      assert.ok((await card.textContent()).includes('compte ChatGPT'));
      await page.getByRole('searchbox',{name:'Rechercher un modèle',exact:true}).fill('');
    }
  }
  if(!live) {
    await page.getByText(/Test OAuth : authentification expirée/).waitFor();
    await page.locator('.model-card').filter({has:page.getByRole('heading',{name:'second-model',exact:true})}).getByRole('button',{name:'Choisir',exact:true}).click();
    assert.equal(await picker.inputValue(),'second-model');
    await Promise.all([page.waitForResponse(r=>r.url().includes('/model-catalog?') && r.status()===200),page.getByRole('button',{name:'Enregistrer dans Hermes',exact:true}).click()]);
    await page.locator('.model-hero h2').filter({hasText:'second-model'}).waitFor();
    await page.getByRole('button',{name:'Tester le modèle sélectionné',exact:true}).click();
    await page.locator('#model-tests article').first().waitFor();
    await page.getByRole('button',{name:'Arrêter le test',exact:true}).first().click();
    await page.locator('#model-tests article').first().filter({hasText:'Interrompue'}).waitFor();
  }
  await page.getByRole('button',{name:'Connexions fournisseurs',exact:true}).click();
  await page.getByRole('heading',{name:'Fournisseurs · default',exact:true}).waitFor();
  await page.getByRole('button',{name:'Ajouter une clé API',exact:true}).click();
  await page.getByRole('heading',{name:'Connexion fournisseur · default',exact:true}).waitFor({timeout:5000}).catch(async error=>{
    console.log('Model QA UI error:',errors);throw error;
  });
  if(!live) {
    await page.locator('#credential-form').getByLabel('Fournisseur',{exact:true}).selectOption('openai');
    await page.getByLabel('Clé API',{exact:true}).fill('browser-key-only-test-double');
    await page.getByRole('button',{name:'Tester la clé avant enregistrement',exact:true}).click();
    await page.locator('#credential-result').filter({hasText:'Clé acceptée'}).waitFor();
    await page.getByRole('button',{name:'Enregistrer la clé dans Hermes',exact:true}).click();
    await page.getByRole('heading',{name:'Fournisseurs · default',exact:true}).waitFor();
    assert.equal(await page.locator('input[name="api_key"]').count(),0);
  }
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.getByRole('button',{name:'Fermer',exact:true}).click();
  await page.getByRole('link',{name:'Agents',exact:true}).click();
  await page.getByRole('button',{name:'Configurer →'}).first().click();
  await page.getByRole('button',{name:'Modèle et fournisseur',exact:true}).click();
  await picker.waitFor();
  await page.getByRole('heading',{name:'Catalogue des modèles',exact:true}).waitFor();
  await page.getByLabel('Profil à configurer').selectOption('default');
  await picker.waitFor();
  await page.locator('.model-card').first().waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
  fs.mkdirSync('/tmp/agent-studio-qa',{recursive:true});
  await page.screenshot({path:'/tmp/agent-studio-qa/'+(live ? 'live-models' : 'models-ui')+'.png',fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  await page.screenshot({path:'/tmp/agent-studio-qa/'+(live ? 'live-models-desktop' : 'models-ui-desktop')+'.png',fullPage:true});
  console.log(live ? 'Live models QA passed: catalogue, providers, agent model panel, mobile; no provider generation or configuration mutation.' : 'Models UI QA passed: default, test/stop, provider key probe/save, expiration warning, agent model panel and mobile. Explicit Hermes double.');
} finally {await browser.close();}
