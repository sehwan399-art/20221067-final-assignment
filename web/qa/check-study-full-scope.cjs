const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');
const zip = require('../vendor/fflate.min.js');

const deck = '시험 전체 슬라이드';
const notes = '별도 시험 필기';
const slides = Array.from({length:42},(_value,index)=>`Exam evidence from slide ${index+1}.`);
const noteFacts = Array.from({length:10},(_value,index)=>`별도 필기의 근거 문장 ${index+1}입니다.`);

function presentation() {
  const padding = ' The original slide describes a distinct part of the lesson.'.repeat(17);
  const entries = slides.map((quote,index)=>[
    `ppt/slides/slide${index+1}.xml`,
    zip.strToU8('<p:sld xmlns:p="urn:slides" xmlns:a="urn:text"><p:sp><a:p><a:r><a:t>'+quote+padding+
      '</a:t></a:r></a:p></p:sp></p:sld>'),
  ]);
  return Buffer.from(zip.zipSync(Object.fromEntries(entries)));
}

(async () => {
  const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
  const browser = await chromium.launch({headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const page = await browser.newPage({acceptDownloads:true});
    const errors = [];
    const surveyed = [];
    const deckRequests = [];
    const noteRequests = [];
    let failedOnce = false;
    page.on('pageerror',error=>errors.push(error.message));
    // This fixture targets the built-in PPTX text reader. Actual slides and PDF preview are covered by check-intake-compat.
    await page.route('**/api/local/file',route=>route.fulfill({status:422,json:{error:'file_unreadable'}}));
    await page.route('**/api/ai/study',async route => {
      const request = route.request().postDataJSON();
      assert.equal(request.consent,true);
      const sourceFor = quote => request.excerpts.findIndex(excerpt=>excerpt.text.includes(quote))+1;
      if (request.mode==='survey') {
        const found = slides.filter(quote=>sourceFor(quote)>0);
        surveyed.push(found);
        if (surveyed.length===2 && !failedOnce) {
          failedOnce=true;
          return route.fulfill({status:400,json:{error:'provider_unavailable'}});
        }
        return route.fulfill({json:{items:found.slice(0,12).map(quote=>({topic:quote,source:sourceFor(quote),quote}))}});
      }
      const deckQuiz = request.excerpts[0].title===deck;
      const requests = deckQuiz ? deckRequests : noteRequests;
      requests.push(request);
      if (deckQuiz && [2,3].includes(requests.length)) {
        return route.fulfill({status:400,json:{error:'incomplete'}});
      }
      const facts = deckQuiz ? [slides.at(-1),...slides.slice(0,9)] : noteFacts;
      const items = facts.map((quote,index)=>({
        topic:(deckQuiz?'슬라이드 개념 ':'별도 필기 개념 ')+(index+1),prompt:(deckQuiz?'슬라이드 문제 ':'별도 필기 문제 ')+(index+1),
        choices:['틀린 보기','맞는 보기','나머지 보기','마지막 보기'],answer:1,explanation:'자료에 근거한 정답입니다.',
        proof:{source:sourceFor(quote),quote},
      }));
      const start = (deckQuiz ? [0,0,0,4,6,8] : [0,4,8])[requests.length-1];
      const count = deckQuiz && requests.length===1 ? 4 : request.count;
      return route.fulfill({json:{items:items.slice(start,start+count)}});
    });

    const study = () => page.getByRole('link',{name:'공부',exact:true}).click();
    const button = name => page.getByRole('button',{name,exact:true});
    const prepare = () => button('보낼 내용 확인').click();
    const send = () => page.getByRole('button',{name:/^(ChatGPT에 보내기|이어서 출제)$/}).click();
    const answer = async name => {
      await page.getByRole('radio',{name,exact:true}).check();
      await button('답안 제출').click();
      await page.locator('#study-feedback').waitFor();
    };
    const prompt = value => page.getByText(value,{exact:true}).waitFor();
    await page.goto(base+'/#study');
    await page.locator('#file-drop').waitFor();
    await page.locator('#file-input').setInputFiles([
      {name:deck+'.pptx',mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation',buffer:presentation()},
      {name:notes+'.txt',mimeType:'text/plain',buffer:Buffer.from(noteFacts.join('\n'))},
    ]);
    await page.waitForFunction(()=>DropApp.state.records.length===2 && DropApp.state.records.every(record=>record.status==='ready'));
    await study();
    await page.getByRole('radio',{name:deck,exact:true}).check();
    await prepare();
    await page.getByText('시험 자료 · '+deck+' · 42번 슬라이드',{exact:true}).waitFor();
    assert.equal(surveyed.length,0);
    await send();
    await page.locator('.study-status').getByText(/일시적으로 응답하지 않아요/).waitFor();
    await send();
    await page.locator('.study-status').getByText(/확인한 문항 4개/).waitFor({timeout:6000});
    assert.deepEqual(deckRequests.map(request=>request.count),[4,4,2]);
    assert.equal(await page.getByText('슬라이드 문제 1',{exact:true}).count(),0);
    await button('이어서 출제').click();
    await page.getByText('슬라이드 문제 1',{exact:true}).waitFor({timeout:6000});
    assert.deepEqual(deckRequests.map(request=>request.count),[4,4,2,2,2,2]);
    assert.ok(deckRequests[3].usedTopics.includes('슬라이드 개념 4'));
    assert.ok(deckRequests.at(-1).usedTopics.includes('슬라이드 개념 8'));
    assert.deepEqual([...new Set(surveyed.flat())],slides);
    assert.deepEqual(surveyed[1],surveyed[2]);
    assert.equal(surveyed.filter(batch=>batch.includes(slides[0])).length,1);
    await answer('틀린 보기');
    await button('강의자료 원문 · 42번 슬라이드').click();
    const evidence = page.locator('#detail-view mark.is-current');
    await evidence.waitFor();
    assert.equal(await evidence.textContent(),slides.at(-1));
    await page.waitForFunction(()=>document.querySelector('.drawer-content')?.scrollTop>0,null,{timeout:3000});
    await page.keyboard.press('Escape');
    await page.locator('.overlay-backdrop').waitFor({state:'hidden'});
    await button('다음 문제').click();
    await prompt('슬라이드 문제 2');
    await page.getByRole('link',{name:'찾기',exact:true}).click();
    await study();
    await prompt('슬라이드 문제 2');

    await page.getByRole('radio',{name:notes,exact:true}).check();
    await prepare();
    await send();
    await prompt('별도 필기 문제 1');
    await answer('맞는 보기');
    await button(deck+' 1회차 이어 풀기').click();
    await prompt('슬라이드 문제 2');
    await page.reload();
    await page.locator('#file-drop').waitFor();
    await study();
    await button(deck+' 1회차 이어 풀기').click();
    await prompt('슬라이드 문제 2');
    await button(notes+' 1회차 이어 풀기').click();
    await page.locator('#study-feedback').getByText('정답이에요.',{exact:true}).waitFor();

    await button('더보기').click();
    await page.locator('#app-menu').getByRole('button',{name:'설정',exact:true}).click();
    const downloading = page.waitForEvent('download');
    await button('내보내기').click();
    const backup = await readFile(await (await downloading).path());
    const restored = await browser.newPage();
    await restored.goto(base+'/');
    await restored.locator('#file-drop').waitFor();
    await restored.locator('#backup-input').setInputFiles({name:'study-progress.zip',mimeType:'application/zip',buffer:backup});
    await restored.waitForFunction(()=>DropApp.state.records.length===2);
    await restored.getByRole('link',{name:'공부',exact:true}).click();
    await restored.getByRole('button',{name:deck+' 1회차 이어 풀기',exact:true}).click();
    await restored.getByText('슬라이드 문제 2',{exact:true}).waitFor();
    await restored.close();
    assert.deepEqual(errors,[]);
    console.log('Whole 42-slide scope, smaller batches after stream interruption, preserved progress, saved quizzes and ZIP resume passed.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
