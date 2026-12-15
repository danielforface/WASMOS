import assert from 'node:assert/strict';
export async function checkPanels(page,base){
 const title=slug=>base.find(p=>p.slug===slug).name;
 const windowFor=slug=>page.locator('[id="win-pkg:wasmos.system.'+slug+'"]');
 const launch=async slug=>{
   const btn=page.locator('[data-package-id="wasmos.system.'+slug+'"] button').first();await btn.evaluate(b=>b.click());
   const iframe=page.locator('iframe[title="'+title(slug)+'"]');await iframe.waitFor({timeout:5000});
   const f=await (await iframe.elementHandle()).contentFrame();await f.waitForFunction(()=>!!window.wasmos);
   return f;
 };
 const shot=async slug=>{
   if(process.env.WASMOS_PANEL_CAPTURE)await windowFor(slug).screenshot({path:process.env.WASMOS_PANEL_CAPTURE+'/'+slug+'.png'});
 };
 const graph=()=>page.evaluate(()=>WASM_OS_V31.graph());
 const deny=async(f,op,v,regex)=>assert.match(await f.evaluate(async([op,v])=>{
    try{await wasmos.call(op,v);return 'unexpected grant';}catch(e){return e.message;}
 },[op,v]),regex);
 const clock=await launch('clock');
 await clock.click('#start');await clock.click('#lap');await clock.click('#start');
 assert.equal(await clock.locator('#laps div').count(),1);
 await clock.fill('#seconds','1');await clock.click('#timer');await clock.waitForFunction(()=>document.querySelector('#message').textContent.length>0);
 await deny(clock,'files',null,/not granted/);await shot('clock');
 const calc=await launch('calculator');await calc.fill('#expr','sqrt(81)+2^3');await calc.press('#expr','Enter');
 assert.equal(await calc.textContent('#answer'),'17');await shot('calculator');
 const files=await launch('files');
 await deny(files,'storage',{action:'read',path:'/shared/../appdata/key'},/נתיב/);
 await deny(files,'storage',{action:'read',path:'/sharedness/file'},/נתיב/);
 await files.click('#create');await files.fill('#filename','סיכום.txt');await files.click('dialog button.primary');
 await files.fill('#editor','שלום WASMOS');await files.click('#save');
 await files.waitForFunction(()=>document.querySelector('#save').disabled);
 await shot('files');
 const terminal=await launch('terminal');
 async function execute(s){
   await terminal.fill('input',s);await terminal.press('input','Enter');
   await terminal.waitForFunction(()=>!document.querySelector('input').disabled);
   return terminal.locator('#out pre').last().textContent();
 }
 assert.equal(await execute('cat סיכום.txt'),'שלום WASMOS');
 assert.match(await execute('call os.math calculate {"expression":"2^8"}'),/"result": 256/);
 assert.match(await execute('call os.time now {}'),/epochMs/);await shot('terminal');
 const services=await launch('services');
 await services.locator('#map button').filter({hasText:'os.math'}).click();
 await services.click('#invoke');await services.waitForSelector('#output:visible');
 assert.equal(JSON.parse(await services.textContent('#output')).result,256);await shot('services');
 const ai=await launch('ai');await ai.waitForFunction(()=>document.querySelector('#provider').options.length>0);
 assert.ok(await ai.isDisabled('#send'));await shot('ai');
 const micro=await launch('microservices');await micro.locator('#providers button').filter({hasText:'Calculator'}).click();
 await shot('microservices');
 const control=await launch('control');await control.locator('#apps button').filter({hasText:'Calculator'}).click();await shot('control');
 const old=(await graph()).services.find(s=>s.name==='os.math').id;
 await control.locator('#detail button').filter({hasText:'הפעלה מחדש'}).click();
 await page.waitForFunction(old=>WASM_OS_V31.graph().services.some(s=>s.name==='os.math'&&s.id!==old),old);
 const restarted=await launch('calculator');await restarted.waitForSelector('#history .item');
 assert.ok((await graph()).services.filter(s=>s.name==='os.math').length===1);
 const camera=await launch('camera');
 await deny(camera,'storage',{action:'read',path:'/shared/סיכום.txt'},/not granted/);
 await windowFor('camera').locator('[data-host-controls] button').first().click();
 await camera.waitForFunction(()=>!document.querySelector('#take').disabled);await camera.click('#take');
 await camera.locator('#photos .tint').click();await camera.waitForSelector('#toast:visible');await shot('camera');
 await windowFor('camera').locator('[data-host-controls] button').last().click();
 const recorder=await launch('recorder'),buttons=windowFor('recorder').locator('[data-host-controls] button');
 await buttons.first().click();await recorder.waitForFunction(()=>document.querySelector('#elapsed').textContent!=='00:00:00');
 await buttons.nth(1).click();assert.equal(await buttons.nth(1).textContent(),'המשך');await buttons.nth(1).click();await buttons.last().click();
 await recorder.waitForSelector('audio');await recorder.click('#clips .primary');await recorder.waitForSelector('#toast:visible');await shot('recorder');
 await page.reload();const restored=await launch('files');await restored.getByText('סיכום.txt',{exact:true}).click();
 await restored.waitForSelector('#editor:visible');assert.equal(await restored.inputValue('#editor'),'שלום WASMOS');
 const index=await restored.evaluate(()=>wasmos.call('files'));
 for(const prefix of ['photo-','recording-'])assert.ok(index.some(n=>n.path.startsWith('/shared/'+prefix)&&n.bytes>0),prefix+' saved');
 console.log('Base panels: clock, calculator, durable shared files, terminal RPC, topology, AI discovery, lifecycle, camera and recorder passed');
}
