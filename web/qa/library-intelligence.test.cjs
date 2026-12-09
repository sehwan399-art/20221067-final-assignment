const test = require('node:test');
const assert = require('node:assert/strict');
const { versionCandidate, compareVersions, sourceMatches, reviewsFor, matchesWatch, createOrganizer } = require('../library-intelligence.js');

const previous = { id:'old', title:'시청 인쇄 견적', createdAt:10, body:'## 2페이지\n금액: 180만원\n납기: 10일' };
const current = { id:'new', title:'시청 인쇄 견적 수정', createdAt:20, body:'## 3페이지\n금액: 210만원\n납기: 14일' };

test('suggesting a version excludes deleted records and compares numeric changes with both page references', () => {
  const deleted = { ...previous, id:'trashed', createdAt:15, deletedAt:18 };
  assert.equal(versionCandidate(current,[deleted,previous]).id,'old');
  const changes = compareVersions(previous.body,current.body);
  assert.deepEqual(changes.map(({ before, after }) => [before.text,after.text,before.page,after.page]), [
    ['금액: 180만원','금액: 210만원',2,3], ['납기: 10일','납기: 14일',2,3],
  ]);
  assert.equal(compareVersions('금액: 100만원\n금액: 200만원','금액: 300만원')
    .some(({ before,after }) => before && after),false);
});

test('a copied passage links to a page from a stored original and evidence removed in a later version prompts review', () => {
  const quote = '회의 장소는 시청 본관 3층 대회의실이며 현장 등록은 오전에 시작합니다.';
  const original = { ...previous, body:'## 4페이지\n'+quote+'\n추가 정보 참고', decision:{ text:'시청에서 만나기', quote } };
  const pasted = { id:'fragment', kind:'note', body:quote+'\n', createdAt:22 };
  assert.deepEqual(sourceMatches(pasted,[pasted,original]).map(({ record,page }) => [record.id,page]), [['old',4]]);
  assert.deepEqual(reviewsFor({ ...current, versionOf:'old' },[original]).map(({ record }) => record.id), ['old']);
  assert.equal(reviewsFor({ ...current, body:quote, versionOf:'old' },[original]).length,0);
});

test('a watch matches future private material only', () => {
  const watch = { terms:['최종','안내'], createdAt:20, kind:'all', category:'all' };
  const record = { ...current, createdAt:21, body:'행사 최종 안내' };
  assert.equal(matchesWatch(watch,record),true);
  for (const invalid of [{ ...record, createdAt:19 }, { ...record, demo:true }, { ...record, deletedAt:23 },
    { ...record, body:'행사 임시 안내' }]) assert.equal(matchesWatch(watch,invalid),false);
});

test('automatic processing only sends queued, approved records and preserves stored data after a limit', async () => {
  const records = [{ ...previous }, { ...current, organization:{ state:'queued' } }];
  let allowed = false;
  let requests = 0;
  const store = {
    all:async () => structuredClone(records),
    getCategories:async () => [{ id:'work',name:'업무' }],
    async patch(id, transform) {
      const index = records.findIndex(record => record.id === id);
      if (index < 0) return null;
      const patch = transform(records[index]);
      if (!patch) return null;
      records[index] = { ...records[index], ...patch };
      return structuredClone(records[index]);
    },
  };
  let limited = true;
  const organizer = createOrganizer({ store, enabled:() => allowed,
    request:async () => {
      requests++;
      if (limited) throw new Error('limited');
      return { summary:'시청의 견적',category:'work',tags:['인쇄'],evidence:[] };
    }, publish:() => {} });
  await organizer.run();
  assert.equal(requests,0);
  allowed = true;
  await organizer.run();
  assert.equal(records[1].organization.state,'held');
  assert.equal(records[1].body,current.body);
  await organizer.run();
  assert.equal(requests,1);
  limited = false;
  records[1].category = 'brand';
  records[1].categoryManual = true;
  await organizer.run({ resume:true });
  assert.equal(records[1].organization.state,'ready');
  assert.equal(records[1].category,'brand');
  assert.equal(records[0].organization,undefined);
  assert.equal(requests,2);
});

test('a record removed after claiming a job never leaves the browser', async () => {
  let record = { ...current, organization:{ state:'queued' } };
  const store = {
    all:async () => record ? [record] : [],
    getCategories:async () => [],
    async get() { record = null; return null; },
    async patch(_id, change) {
      const updates = record && change(record);
      if (!updates) return null;
      record = { ...record,...updates };
      return record;
    },
  };
  let sent = false;
  const organizer = createOrganizer({ store, enabled:() => true, publish:() => {}, request:async () => { sent = true; } });
  await organizer.run();
  assert.equal(sent,false);
});

test('a transient network failure does not keep newly added documents from being summarized', async () => {
  const records = [{ ...previous, organization:{ state:'queued' } }];
  const sent = [];
  const store = {
    all:async () => structuredClone(records),
    getCategories:async () => [],
    async patch(id, change) {
      const index = records.findIndex(record => record.id === id);
      const next = index >= 0 ? change(records[index]) : null;
      if (!next) return null;
      records[index] = { ...records[index],...next };
      return structuredClone(records[index]);
    },
  };
  const worker = createOrganizer({ store, enabled:() => true, publish:() => {},
    request:async ({ text }) => {
      sent.push(text);
      if (sent.length === 1) throw new Error('unavailable');
      return { summary:'내용 요약',category:null,tags:[],evidence:[] };
    },
  });
  await worker.run();
  records.push({ ...current, organization:{ state:'queued' } });
  await worker.run();
  assert.deepEqual(sent,[previous.body,current.body]);
  assert.equal(records[0].organization.state,'held');
  assert.equal(records[1].organization.state,'ready');
});

test('opening under the browser lock marks abandoned running work and does not resend it', async () => {
  let record = { ...current, organization:{state:'running',startedAt:90} };
  const store = {
    all:async () => [structuredClone(record)],
    getCategories:async () => [],
    async patch(_id, change) {
      const updates = change(record);
      if (!updates) return null;
      record = { ...record,...updates };
      return structuredClone(record);
    },
  };
  let sent = false;
  const worker = createOrganizer({ store,enabled:() => true,publish:() => {},clock:() => 100,
    recoverInterrupted:true,request:async () => { sent = true; } });
  await worker.run();
  assert.deepEqual(record.organization,{state:'held',error:'interrupted'});
  assert.equal(sent,false);
});
