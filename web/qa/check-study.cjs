const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const path = require('node:path');

const lecture = '인지심리학 3주차 강의';
const principle = 'Spaced review improves long-term recall.';
const firstQuestion = '장기 기억에 도움이 되는 복습 방법은 무엇인가요?';
const concepts = ['간격 효과','인출 연습','분산 연습','절차 기억','작업 기억','일화 기억','의미 기억','주의 전환','조작적 조건화','고전적 조건화',
  '점화','선택적 주의','동기','감각 기억','관찰 학습','체화 인지','강화','각성','군집화','범주화'];
const evidence = [principle,...concepts.slice(1).map((_topic,index)=>'Study evidence for concept '+(index+1)+'.')];

function lecturePdf() {
  const stream = rows => {
    const commands = 'BT /F1 14 Tf 50 690 Td '+rows.map(row=>'('+row+') Tj').join(' 0 -24 Td ')+' ET';
    return '<< /Length '+commands.length+' >>\nstream\n'+commands+'\nendstream';
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[6,7].map(id => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents '+id+' 0 R >>'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(['Cognitive Psychology - Week 3']),stream(evidence),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object,index) => {
    const offset = pdf.length;
    pdf += (index+1)+' 0 obj\n'+object+'\nendobj\n';
    return offset;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 8\n0000000000 65535 f \n'+offsets.map(value=>String(value).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return Buffer.from(pdf);
}

(async () => {
  const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
  const screenshotDir = process.env.DROP_STUDY_SCREENSHOTS;
  const browser = await chromium.launch({headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:screenshotDir?1020:880}});
    const requests = [];
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/ai/status',route=>route.fulfill({json:{state:'disconnected'}}));
    await page.route('**/api/ai/study',route=>{
      const request = route.request().postDataJSON();
      requests.push(request);
      if (requests.length === 8) return route.fulfill({json:{items:[]}});
      const start = [0,4,8,0,10,14,18][requests.length-1];
      const items = concepts.slice(start,start+request.count).map((topic,offset)=>{
        const index = start+offset;
        const quote = evidence[index];
        const proof = {source:request.excerpts.findIndex(excerpt=>excerpt.text.includes(quote))+1,quote};
        return {
          topic,prompt:index ? topic+'의 예시는 무엇인가요?' : firstQuestion,
          choices:index ? ['첫째 보기','둘째 보기','셋째 보기','넷째 보기'] :
            ['한 번에 몰아서 복습','시간을 두고 나누어 복습','복습 횟수를 줄임','자료의 순서만 바꿈'],
          answer:1,explanation:topic+'의 핵심 원리는 발췌에서 확인할 수 있습니다.',proof,
        };
      });
      return route.fulfill({json:{items}});
    });

    const screenshot = async name => {
      if (!screenshotDir) return;
      await page.locator('.toast').first().waitFor({state:'hidden'});
      await page.evaluate(async()=>{await document.fonts.ready;window.scrollTo({top:0,behavior:'instant'});});
      await page.screenshot({path:path.join(screenshotDir,name),animations:'disabled'});
    };
    const openStudy = () => page.getByRole('link',{name:'공부',exact:true}).click();
    const action = name => page.getByRole('button',{name,exact:true});
    const preview = () => action('보낼 내용 확인').click();
    const send = () => action('ChatGPT에 보내기').click();
    const choose = async name => {
      await page.getByRole('radio',{name,exact:true}).check();
      await action('답안 제출').click();
    };
    await page.goto(base+'/#study');
    await page.locator('#file-drop').waitFor();
    const file = (name,text)=>({name:name+'.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
    await page.locator('#file-input').setInputFiles([
      {name:lecture+'.pdf',mimeType:'application/pdf',buffer:lecturePdf()},
      file('공부와 무관한 파일','전송 범위에서 제외하는 테스트 자료'),
    ]);
    try {
      await page.waitForFunction(()=>DropApp.state.records.length===2 && DropApp.state.records.every(record=>record.status==='ready'),null,{timeout:10000});
    } catch (error) {
      const inputs = await page.evaluate(()=>window.DropApp?.state.records.map(({filename,status,warning})=>({filename,status,warning})));
      throw new Error(JSON.stringify({inputs,errors}),{cause:error});
    }

    await openStudy();
    await page.getByRole('heading',{name:'시험 연습',exact:true}).waitFor();
    assert.equal(await action('과제 점검').count(),0);
    await screenshot('study-home.png');
    await page.getByRole('radio',{name:'공부와 무관한 파일',exact:true}).check();
    await page.getByRole('searchbox',{name:'자료 이름으로 찾기'}).fill('3주차');
    await page.getByRole('radio',{name:lecture,exact:true}).check();
    await page.getByText('선택 1 / 1',{exact:true}).waitFor();
    await preview();
    assert.equal(requests.length,0);
    await page.getByText('시험 자료 · '+lecture+' · 2쪽',{exact:true}).click();
    await page.locator('.study-excerpts blockquote').filter({hasText:principle}).waitFor();
    await send();
    await page.getByText(firstQuestion,{exact:true}).waitFor();
    assert.deepEqual(requests.map(request=>request.count),[4,4,2]);
    assert.ok(requests[0].consent);
    assert.deepEqual(requests[0].usedTopics,[]);
    assert.deepEqual([...new Set(requests[0].excerpts.map(excerpt=>excerpt.title))],[lecture]);
    assert.equal(await page.getByText(principle,{exact:true}).count(),0);
    await page.getByRole('heading',{name:'문제 1 / 10',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>DropApp.state.records.find(r=>r.studyHistory)?.studyHistory.length),10);
    await screenshot('study-question.png');
    await choose('한 번에 몰아서 복습');
    await page.getByText('오답 복습에 저장했어요.',{exact:true}).waitFor();
    await screenshot('study-quiz.png');
    await action('강의자료 원문 · 2쪽').click();
    await page.getByText('1 / 1 · 2쪽',{exact:true}).waitFor();
    await page.locator('.pdf-find-highlight.is-current').first().waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.overlay-backdrop').waitFor({state:'hidden'});
    for (let index=2; index<=10; index++) {
      await action('다음 문제').click();
      await page.getByRole('heading',{name:'문제 '+index+' / 10',exact:true}).waitFor();
      await choose(index===2 ? '첫째 보기' : '둘째 보기');
    }
    await action('결과 보기').click();
    await page.getByText('8/10문제 정답',{exact:true}).waitFor();

    await page.getByRole('button',{name:'더보기',exact:true}).click();
    await page.locator('#app-menu').getByRole('button',{name:'설정',exact:true}).click();
    const downloading = page.waitForEvent('download');
    await action('내보내기').click();
    const download = await downloading;
    const restored = await browser.newPage();
    await restored.goto(base+'/');
    await restored.locator('#file-drop').waitFor();
    await restored.locator('#backup-input').setInputFiles({
      name:'quiz-backup.zip',mimeType:'application/zip',buffer:await readFile(await download.path()),
    });
    await restored.waitForFunction(()=>DropApp.state.records.length===2);
    await restored.getByRole('link',{name:'공부',exact:true}).click();
    await restored.getByRole('button',{name:'간격 효과 다시 풀기',exact:true}).waitFor();
    assert.equal(await restored.evaluate(()=>DropApp.state.records.find(r=>r.studyHistory)?.studyHistory.length),10);
    await restored.getByRole('button',{name:'간격 효과 다시 풀기',exact:true}).click();
    await restored.getByText(firstQuestion,{exact:true}).waitFor();
    await restored.close();

    await page.reload();
    await page.locator('#file-drop').waitFor();
    await openStudy();
    await action('간격 효과 다시 풀기').click();
    await page.getByText(firstQuestion,{exact:true}).waitFor();
    await choose('한 번에 몰아서 복습');
    await page.getByText('오답 복습에 저장했어요.',{exact:true}).waitFor();
    await action('간격 효과 다시 풀기').click();
    await choose('시간을 두고 나누어 복습');
    await page.getByText('정답이에요. 복습 목록에서 완료했어요.',{exact:true}).waitFor();
    assert.equal(await action('간격 효과 다시 풀기').count(),0);
    await action('인출 연습 다시 풀기').waitFor();
    assert.equal(requests.length,3);

    await preview();
    await page.getByText('출제에서 제외할 개념 10개 · 함께 전송',{exact:true}).waitFor();
    await send();
    await page.getByText('이전에 출제한 개념이나 근거가 겹쳤어요. 다시 출제해 주세요.',{exact:true}).waitFor();
    assert.deepEqual(new Set(requests[3].usedTopics),new Set(concepts.slice(0,10)));
    await send();
    await page.getByText('점화의 예시는 무엇인가요?',{exact:true}).waitFor();
    await page.getByRole('heading',{name:'문제 1 / 10',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>DropApp.state.records.find(r=>r.studyHistory)?.studyHistory.length),20);
    await preview();
    await send();
    await page.getByRole('heading',{name:'새 개념 10개를 찾기 어려워요',exact:true}).waitFor();

    await preview();
    await page.evaluate(async title=>{
      const record = (await DropStore.all()).find(item=>item.title===title);
      await DropStore.patch(record.id,{body:record.body+'\n새로운 수정'});
    },lecture);
    await send();
    await page.getByText('공부에 사용한 자료나 복습 기록이 바뀌었어요. 다시 선택해 주세요.',{exact:true}).waitFor();
    assert.equal(requests.length,8);
    await page.setViewportSize({width:390,height:800});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.equal((await page.getByRole('link',{name:'공부',exact:true}).getAttribute('aria-current')),'page');
    assert.deepEqual(errors,[]);
    console.log('시험 10문제와 채점, PDF 근거 이동, 오답 복원 및 로컬 재풀이, 출제 이력·중복 거절·근거 부족, 전송 보호 통과');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
