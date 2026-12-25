// Real public-repository discovery in deployed Studio. No skill installation.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const config=Object.fromEntries(fs.readFileSync('.env','utf8').split('\n').filter(s=>s && !s.startsWith('#')).map(s=>{const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)];}));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:['--no-sandbox']});
try {
 const page=await browser.newPage({baseURL:process.env.STUDIO_TEST_URL || 'http://127.0.0.1:3010'});
 let installs=0;
 await page.route('**/api/skills/repository/*/install',async r=>{installs++;await r.abort();});
 await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
 await page.goto('/');
 await page.getByLabel('Mot de passe de l’application').fill(config.STUDIO_PASSWORD);
 await page.getByRole('button',{name:'Ouvrir mon espace'}).click();
 await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
 const state=await (await page.request.get('/api/state')).json();
 const agent=state.agents.find(a=>a.profile==='developpeur');assert.ok(agent);
 await page.getByRole('link',{name:'Skills',exact:true}).click();
 await page.getByLabel('Profil concerné').selectOption(agent.id);
 await page.getByRole('button',{name:'Installer un dépôt GitHub',exact:true}).click();
 await page.getByLabel('Racine du dépôt GitHub').fill('https://github.com/jakubkrehel/skills');
 const resultPromise=page.waitForResponse(r=>r.url().endsWith('/api/skills/repository/preview'),{timeout:75000});
 await page.getByRole('button',{name:'Découvrir les compétences'}).click();
 const response=await resultPromise;assert.equal(response.status(),200);
 const batch=await response.json();assert.match(batch.revision,/^[0-9a-f]{40}$/);
 assert.ok(batch.items.some(i=>i.name==='better-interface'));
 assert.ok(batch.items.length>1);
 assert.ok(batch.items.every(i=>i.source.includes(batch.revision)));
 const summary=page.locator('#repository-items summary').filter({hasText:'Aperçu de better-interface'});
 await summary.waitFor();await summary.click();
 assert.equal(await page.getByRole('button',{name:'Installer la sélection'}).isDisabled(),true);
 assert.equal(installs,0);
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.getByRole('button',{name:'Fermer',exact:true}).click();
 await page.locator('[data-action="repository-open"][data-id="'+batch.id+'"]').click();
 await page.locator('#repository-items summary').filter({hasText:'Aperçu de better-interface'}).waitFor();
 console.log(JSON.stringify({live_repository_discovery:'ok',skills:batch.items.length,revision:batch.revision,counts:batch.counts,installations:installs,mobile:'ok',history:'ok'}));
} finally {await browser.close();}
