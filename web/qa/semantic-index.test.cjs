const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { webcrypto } = require('node:crypto');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const window = {};
runInNewContext(readFileSync(join(__dirname,'../semantic-search.js'),'utf8'),{window,crypto:webcrypto,TextEncoder});
const { create,merge } = window.DropSemantic;
const axis = Float32Array.of(1,0);
const other = Float32Array.of(0,1);

function library(input) {
  let record = input;
  let cache;
  return {
    adapter:{
      get:async () => record,
      getSemanticIndex:async () => cache,
      saveSemanticIndex:async (_id,entry,isCurrent) => {
        if (!isCurrent(record)) return false;
        cache = entry;
        return true;
      },
    },
    get index() {return cache;},
    change:changed => {record = changed;},
  };
}

test('results retain the actual PDF page containing the best passage',async () => {
  const record = {id:'sample',mime:'application/pdf',body:'## 1페이지\n\n첫 페이지\n\n## 7페이지\n\n검색할 원문',title:'문서'};
  const { adapter } = library(record);
  const service = create({store:adapter,encode:async (kind,texts) =>
    kind === 'query' ? [axis] : texts.map(text => text === '검색할 원문' ? axis : other)});
  const hits = await service.search([record],'질의',new AbortController().signal,() => {});
  const [result] = merge([],hits,[record]);
  assert.equal(result.match.page,7);
  assert.equal(result.match.snippet,'검색할 원문');
});

test('a concurrent edit prevents saving or returning an outdated passage',async () => {
  const record = {id:'sample',mime:'text/plain',title:'문서',body:'처음 본문'};
  const fixture = library(record);
  const service = create({store:fixture.adapter,encode:async (kind,texts) => {
    if (kind === 'passage') fixture.change({...record,body:'수정한 본문'});
    return texts.map(() => axis);
  }});
  const hits = await service.search([record],'질의',new AbortController().signal,() => {});
  assert.equal(hits.size,0);
  assert.equal(fixture.index,undefined);
});

test('rank fusion keeps exact names first and uses only eligible semantic records',() => {
  const exact = {id:'exact',title:'정확 파일'};
  const semantic = {id:'semantic',title:'관련 문서'};
  const excluded = {id:'excluded',title:'필터 밖 문서'};
  const hits = new Map([
    [semantic.id,{source:semantic,score:0.84,field:'본문',quote:'관련 문구'}],
    [excluded.id,{source:excluded,score:0.99,field:'본문',quote:'필터 밖 문구'}],
  ]);
  const rows = merge([{record:exact,match:{exact:true,field:'파일명'}}],hits,[exact,semantic]);
  assert.equal(JSON.stringify(rows.map(row => row.record.id)),JSON.stringify(['exact','semantic']));
});
