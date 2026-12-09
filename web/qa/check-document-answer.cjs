const { chromium } = require('playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const page = await browser.newPage({viewport:{width:1120,height:820}});
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    const requests = [];
    await page.route('**/api/ai/status', route => route.fulfill({ json:{ state:'disconnected' } }));
    await page.route('**/api/ai/answer',async route => {
      const data = route.request().postDataJSON();
      requests.push(data);
      if (requests.length===1) {
        return route.fulfill({ status:400, json:{ error:'provider_unavailable' } });
      }
      const place = data.sources.findIndex(source => source.text.includes('장소는 시청입니다.'));
      const date = data.sources.findIndex(source => source.text.includes('모임은 화요일입니다.'));
      return route.fulfill({json:{
        answer:data.previous?'화요일 일정입니다.':'화요일에 시청에서 만나요.',insufficient:false,
        citations:[{source:place+1,quote:'장소는 시청입니다.'},{source:date+1,quote:'모임은 화요일입니다.'}],
      }});
    });
    await page.goto(base+'/');
    await page.locator('#file-input').setInputFiles([
      {name:'장소 안내.txt',mimeType:'text/plain',buffer:Buffer.from('장소는 시청입니다.\n\n모임은 화요일입니다.')},
      {name:'일정 안내.txt',mimeType:'text/plain',buffer:Buffer.from('모임은 화요일입니다.')},
      {name:'대조 자료.txt',mimeType:'text/plain',buffer:Buffer.from('보내면 안 되는 대조 자료입니다.')},
    ]);
    await page.waitForFunction(() => DropApp.state.records.length===3 && DropApp.state.records.every(record => record.status==='ready'));
    for (const view of ['.main-nav [data-view="find"]','.history-link']) {
      await page.locator(view).click();
      await page.getByRole('button',{name:'여러 자료 선택',exact:true}).click();
      for (const title of ['장소 안내','일정 안내']) await page.getByRole('checkbox',{name:title+' 선택',exact:true}).check();
      const toolbar = page.getByRole('group',{name:'여러 자료 선택'});
      assert.equal(await toolbar.getByRole('button',{name:'자료에 질문',exact:true}).count(),0);
      await toolbar.getByRole('button',{name:'일괄 편집',exact:true}).waitFor();
      await toolbar.getByRole('button',{name:'선택 취소',exact:true}).click();
    }
    await page.getByRole('button',{name:'장소 안내 열기',exact:true}).click();
    await page.getByRole('button',{name:'자료에 질문',exact:true}).click({timeout:4000});
    const dialog = page.getByRole('region',{name:'자료에 질문하기'});
    const question = dialog.getByRole('textbox',{name:'질문',exact:true});
    const paneBounds = () => page.evaluate(() => ({
      question:document.querySelector('#detail-answer-panel').getBoundingClientRect().toJSON(),
      reader:document.querySelector('.drawer-content').getBoundingClientRect().toJSON(),
    }));
    await dialog.waitFor({timeout:3000});
    await page.locator('#detail-view').getByText('장소는 시청입니다.',{exact:true}).waitFor();
    const wide = await paneBounds();
    assert.ok(wide.question.x+wide.question.width <= wide.reader.x+1);
    await question.evaluate(field => { window.openQuestion = field; });
    async function prepare(value) {
      await question.fill(value);
      await dialog.getByRole('button',{name:'보낼 내용 확인',exact:true}).click();
      await dialog.getByRole('button',{name:'ChatGPT에 보내기',exact:true}).waitFor();
    }

    await prepare('언제 어디로 가요?');
    assert.equal(requests.length,0);
    assert.match(await dialog.innerText(),/장소는 시청입니다\./);
    assert.doesNotMatch(await dialog.innerText(),/보내면 안 되는 대조/);
    await dialog.getByRole('button',{name:'ChatGPT에 보내기',exact:true}).click();
    await dialog.getByText('ChatGPT 서비스가 일시적으로 응답하지 않아요. 잠시 후 다시 시도해 주세요.',{exact:true}).waitFor({timeout:4000});
    assert.equal(await question.inputValue(),'언제 어디로 가요?');
    assert.equal(requests.length,1);
    await dialog.getByRole('button',{name:'ChatGPT에 보내기',exact:true}).click();
    await dialog.getByText('화요일에 시청에서 만나요.',{exact:true}).waitFor();
    assert.equal(requests.length,2);
    assert.deepEqual(requests[1],requests[0]);
    assert.equal(requests[0].consent,true);
    assert.equal(requests[0].sources.length,1);
    assert.doesNotMatch(JSON.stringify(requests[0]),/보내면 안 되는 대조/);

    await dialog.getByRole('button',{name:/장소는 시청입니다/}).click();
    await page.locator('.detail-title').getByText('장소 안내',{exact:true}).waitFor();
    await page.locator('#detail-view mark.is-current').getByText('장소는 시청입니다.',{exact:true}).waitFor();
    assert.ok(await question.evaluate(field => field===window.openQuestion));
    await page.getByRole('button',{name:'요약',exact:true}).click();
    await page.locator('#organization-panel').waitFor();
    assert.ok(await question.evaluate(field => field===window.openQuestion));
    await page.getByRole('button',{name:'원문',exact:true}).click();
    await prepare('그 모임의 날짜만 알려줘');
    assert.equal(requests.length,2);
    await dialog.getByRole('button',{name:'ChatGPT에 보내기',exact:true}).click();
    await dialog.getByText('화요일 일정입니다.',{exact:true}).waitFor();
    assert.equal(requests[2].previous.question,'언제 어디로 가요?');
    await dialog.getByRole('button',{name:'새 메모로 저장',exact:true}).last().click();
    await page.waitForFunction(async () => (await DropStore.all()).some(record => record.title.startsWith('AI 답변') &&
      record.body.includes('화요일 일정입니다.') && record.body.includes('장소 안내') && !record.organization));

    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'대조 자료 열기',exact:true}).click();
    await page.setViewportSize({width:390,height:780});
    await page.locator('#detail-view').evaluate(element => { window.readerContents = element.firstElementChild; });
    await page.getByRole('button',{name:'자료에 질문',exact:true}).click();
    await dialog.waitFor();
    const narrow = await paneBounds();
    assert.ok(narrow.reader.y+narrow.reader.height <= narrow.question.y+1);
    assert.ok(await page.locator('#detail-view').evaluate(element => element.firstElementChild===window.readerContents));
    await question.fill('작성 중인 질문');
    await page.getByRole('button',{name:'내 메모',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    await page.getByRole('textbox',{name:'이 기록의 내 메모',exact:true}).waitFor();
    await page.getByRole('button',{name:'자료에 질문',exact:true}).click();
    assert.equal(await question.inputValue(),'작성 중인 질문');
    await prepare('이 파일에서 무엇을 확인할 수 있나요?');
    assert.match(await dialog.innerText(),/보내면 안 되는 대조 자료입니다\./);
    assert.doesNotMatch(await dialog.innerText(),/장소는 시청입니다/);
    await page.evaluate(async () => {
      const record = (await DropStore.all()).find(item => item.title==='대조 자료');
      await DropStore.patch(record.id,{body:'검토 후 원문이 바뀌었습니다.'});
    });
    await dialog.getByRole('button',{name:'ChatGPT에 보내기',exact:true}).click();
    await dialog.getByText('원문이 바뀌었어요. 보낼 내용을 다시 확인해주세요.',{exact:true}).waitFor();
    assert.equal(requests.length,3);
    console.log('질문 오류 안내와 재전송, 좌우·모바일 분할 화면, 원문·근거 이동, 대화와 질문 초안 유지, 전송 확인·변경 보호, 메모 저장 통과');
  } finally { await browser.close(); }
})().catch(error => { console.error(error);process.exitCode = 1; });
