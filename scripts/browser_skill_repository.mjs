// Browser regression with explicit repository/install doubles. No native installation.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const config=Object.fromEntries(fs.readFileSync('.env','utf8').split('\n').filter(s=>s && !s.startsWith('#')).map(s=>{const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)];}));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true,args:['--no-sandbox']});
try {
 const page=await browser.newPage({baseURL:process.env.STUDIO_TEST_URL || 'http://127.0.0.1:3010'});
 await page.route('**/assets/app.js',r=>r.fulfill({contentType:'text/javascript',body:fs.readFileSync('static/app.js','utf8')}));
 const extraItems=Array.from({length:249},(_,i)=>({id:'extra-'+i,name:'extra-'+i,path:'skills/extra-'+i+'/SKILL.md',content:'# Extra '+i,files:['SKILL.md','scripts/run.py'],status:'available'}));
 const selectedIds=['alpha','beta',...extraItems.map(item=>item.id)];
 let batch=null,installs=0;
 await page.route('**/api/agents/*/skill-batches',r=>r.fulfill({json:batch ? [batch] : []}));
 await page.route('**/api/skills/repository/**',async route=>{
  const request=route.request(),body=request.method()==='POST' ? request.postDataJSON() : {};
  if(request.url().endsWith('/preview')) {
   batch={id:'batch-qa',agent_id:body.agent_id,source:body.source,revision:'a'.repeat(40),status:'discovered',created_at:new Date().toISOString(),items:[
    {id:'alpha',name:'alpha',path:'skills/alpha/SKILL.md',content:'# Alpha <script>window.UNSAFE=true</script>',files:['SKILL.md'],status:'available'},
    {id:'beta',name:'beta',path:'skills/beta/SKILL.md',content:'# Beta',files:['SKILL.md'],status:'available'},
    ...extraItems,
    ...Array.from({length:816},(_,i)=>({id:'variant-'+i,name:'alpha',path:'docs/variant-'+i+'/skills/alpha/SKILL.md',content:'# Alpha variant',files:['SKILL.md'],status:'duplicate'})),
    {id:'existing',name:'existing',path:'existing/SKILL.md',content:'# Existing',files:['SKILL.md'],status:'existing'},
   ]};
  } else if(request.url().endsWith('/install')) {
   installs++;assert.equal(body.reviewed,true);assert.deepEqual(body.item_ids,selectedIds);
   batch.status='completed_with_errors';batch.items.filter(item=>item.status==='available').forEach(item=>item.status='installed');batch.items[1].status='failed';batch.items[1].diagnostic='Installation refusée (double).';
  }
  await route.fulfill({json:batch});
 });
 await page.addInitScript(() => localStorage.setItem('agent-studio.language', 'fr'));
 await page.goto('/');
 await page.getByLabel('Mot de passe de l’application').fill(config.STUDIO_PASSWORD);
 await page.getByRole('button',{name:'Ouvrir mon espace'}).click();
 await page.getByRole('heading',{name:'Les projets prennent vie.'}).waitFor();
 await page.getByRole('link',{name:'Skills',exact:true}).click();
 await page.getByRole('button',{name:'Installer un dépôt GitHub',exact:true}).click();
 const submit=page.getByRole('button',{name:'Installer la sélection'}),review=page.getByRole('checkbox',{name:'J’ai vérifié la source et les aperçus des compétences sélectionnées.'});
 assert.equal(await submit.isDisabled(),true);
 await page.getByLabel('Racine du dépôt GitHub').fill('https://github.com/example/skills');
 await page.getByRole('button',{name:'Découvrir les compétences'}).click();
 await page.getByText('251 compétence(s) sélectionnée(s) sur 251 disponible(s)',{exact:true}).waitFor();
 await page.getByText('1 déjà présente(s) · 816 variante(s) écartée(s) · 0 conflit(s) sans version principale',{exact:true}).waitFor();
 assert.equal(await page.locator('[name="repository_item"]:disabled').count(),817);
 await page.getByText('Aperçu de alpha · 1 fichier(s)',{exact:true}).first().click();
 assert.equal(await page.evaluate(()=>window.UNSAFE),undefined);
 await page.getByRole('button',{name:'Tout désélectionner',exact:true}).click();
 await review.check();assert.equal(await submit.isDisabled(),true);
 await page.getByRole('button',{name:'Tout sélectionner',exact:true}).click();
 assert.equal(await page.locator('[name="repository_item"]:checked:enabled').count(),251);
 await page.getByText('251 compétence(s) sélectionnée(s) sur 251 disponible(s)',{exact:true}).waitFor();
 assert.equal(await review.isChecked(),false);
 await review.check();assert.equal(await submit.isEnabled(),true);
 await submit.click();
 await page.getByText('Installée et vérifiée',{exact:true}).first().waitFor();
 await page.getByText('Installation refusée (double).',{exact:true}).waitFor();
 assert.equal(installs,1);
 await page.getByRole('button',{name:'Fermer',exact:true}).click();
 await page.getByRole('button',{name:'Ouvrir le suivi',exact:true}).click();
 await page.getByText('Lot terminé avec des éléments à vérifier',{exact:true}).waitFor();
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 console.log('Repository UI passed: discovery, escaped previews, selecting and submitting all 251 skills, select all/none, review, partial failures, persistent history and mobile. Explicit doubles only.');
} finally {await browser.close();}
