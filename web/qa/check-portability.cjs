const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const zip=require('../vendor/fflate.min.js');
const baseURL=process.env.DROP_BASE_URL||'http://127.0.0.1:3000';
const out=path.join(__dirname,'artifacts'),fixtures=path.join(__dirname,'fixtures');

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    const context=await browser.newContext({viewport:{width:1137,height:773}});
    const page=await context.newPage(),errors=[],external=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).hostname!=='127.0.0.1')external.push(r.url());});
    await page.goto(baseURL+'/#add');
    await page.waitForFunction(()=>window.DropApp);
    await page.evaluate(async()=>{await document.fonts.ready;await Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{})));});
    await page.screenshot({path:path.join(out,'08-reference-size.png')});
    const archive=zip.unzipSync(fs.readFileSync(path.join(out,'backup.zip')));
    const data=JSON.parse(zip.strFromU8(archive['records.json']));
    await page.locator('#backup-input').setInputFiles(path.join(out,'backup.zip'));
    await page.waitForFunction(()=>DropApp.state.records.length===7);
    const restored=await page.evaluate(async()=>Promise.all(DropApp.state.records.map(async d=>{
      const bytes=await (await DropStore.asset(d.id)).arrayBuffer();
      const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      return {id:d.id,hash:Array.from(digest).map(v=>v.toString(16).padStart(2,'0')).join('')};
    })));
    for(const d of restored)assert.equal(d.hash,createHash('sha256').update(archive['originals/'+d.id]).digest('hex'));
    await page.reload();await page.waitForFunction(()=>DropApp.state.records.length===7);
    assert.ok(await page.evaluate(()=>DropApp.state.records.some(d=>d.notes.includes('비밀초록메모'))));

    // A backup's source URL must never become an executable link.
    const original=data.records[0],unsafeId='invalid-url-fixture';
    const unsafe={...original,id:unsafeId,url:'javascript:alert(1)'};
    const malformed=zip.zipSync({'records.json':zip.strToU8(JSON.stringify({format:'dropmyinfo',version:1,records:[unsafe]})),['originals/'+unsafeId]:archive['originals/'+original.id]});
    await page.locator('#backup-input').setInputFiles({name:'malformed.zip',mimeType:'application/zip',buffer:Buffer.from(malformed)});
    await page.waitForFunction(()=>DropApp.state.records.length===8);
    assert.equal(await page.evaluate(()=>DropApp.state.records.find(d=>d.id==='invalid-url-fixture').url),null);

    const pdf=fs.readFileSync(path.join(fixtures,'research.pdf'),'utf8').replace('MATERIAL MEMORY BRAND RESEARCH','                             ');
    await page.locator('#file-input').setInputFiles({name:'scanned.pdf',mimeType:'application/pdf',buffer:Buffer.from(pdf)});
    await page.waitForFunction(()=>DropApp.state.records.some(d=>d.filename==='scanned.pdf'&&d.status==='stored'));
    const scanned=await page.evaluate(()=>DropApp.state.records.find(d=>d.filename==='scanned.pdf'));
    assert.equal(scanned.body,'');assert.match(scanned.warning,/OCR/);
    await page.locator('#capture-input').fill('https://%');await page.locator('.round-submit').click();
    await page.waitForFunction(()=>DropApp.state.records.some(d=>d.body==='https://%'));
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);

    const local=await browser.newContext(),filePage=await local.newPage();
    await filePage.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href+'#add');
    await filePage.waitForFunction(()=>window.DropApp);
    await filePage.locator('#capture-input').fill('파일 직접 실행에서도 남기는 메모');await filePage.locator('.round-submit').click();
    await filePage.waitForFunction(()=>DropApp.state.records.length===1);
    await filePage.locator('[data-action="samples"]').first().click();
    await filePage.locator('.main-nav [data-view="space"]').click();
    await filePage.waitForFunction(()=>DropApp.state.map?.points.length>20);
    console.log(JSON.stringify({passed:['Docker HTTP UI','backup import into empty library','all original SHA-256 hashes','reload after restore','backup URL validation','empty PDF status','malformed URL capture','direct HTML capture and 3D'],pageErrors:errors,externalRuntimeRequests:external},null,2));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
