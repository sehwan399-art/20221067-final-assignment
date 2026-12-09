const test = require('node:test');
const assert = require('node:assert/strict');
const {createPacket, validProof, restoreMisses, restoreHistory, rememberQuiz, applyAttempt,
  newQuiz, restoreQuizzes, updateQuiz} = require('../study.js');

const pdf = {id:'lecture',title:'인지심리 강의',body:'## 1페이지\n\n관찰 학습 개요\n\n## 2페이지\n\n간격을 두고 복습하면 장기 기억에 도움이 된다.'};
const proof = {page:2,quote:'간격을 두고 복습하면 장기 기억에 도움이 된다.'};
const question = {topic:'간격 효과',prompt:'장기 기억을 높이려면 어떻게 복습할까요?',answer:1,
  choices:['몰아서 복습','나누어 복습','복습 생략','자료 정리'],explanation:'복습 시간의 간격을 두면 기억에 도움이 됩니다.',proof};

test('study packets keep their source pages and include previously generated concepts from that material', () => {
  const history = [{topic:question.topic,prompt:question.prompt,quote:proof.quote}];
  const quiz = createPacket({...pdf,studyHistory:history});
  assert.deepEqual(quiz.sources.map(({id,page,role})=>[id,page,role]),[
    ['lecture',1,'material'],['lecture',2,'material'],
  ]);
  assert.deepEqual(quiz.usedTopics,[question.topic]);
  assert.equal(validProof(pdf,proof),true);
  assert.equal(validProof(pdf,{...proof,page:1}),false);
  assert.equal(validProof({...pdf,deletedAt:1},proof),false);
  const expanded = createPacket({...pdf,body:'가'.repeat(20000)});
  assert.equal(expanded.source.complete,true);
  assert.ok(expanded.batches.length > 1);
  assert.ok(expanded.sources.every(excerpt => excerpt.text.length<=1600));
  assert.equal(createPacket({...pdf,demo:true}),null);
  assert.equal(createPacket([pdf,pdf]),null);
});

test('whole presentation scope retains the final slide and each source in an ordered batch', () => {
  const slides = Array.from({length:36},(_value,index) => `## ${index+1}번 슬라이드\n\n출제 근거 ${index+1} ${'교재 내용 '.repeat(140)}`);
  const record = {id:'slides',kind:'presentation',title:'강의 슬라이드',body:slides.join('\n\n')};
  const packet = createPacket(record);
  assert.equal(packet.source.complete,true);
  assert.ok(packet.batches.length > 1);
  assert.deepEqual(packet.batches.flat().map(source=>source.page),slides.map((_slide,index)=>index+1));
  assert.match(packet.batches.at(-1).at(-1).text,/출제 근거 36/);
  assert.equal(validProof(record,{page:36,quote:'출제 근거 36'}),true);
  assert.equal(createPacket({...record,body:record.body+'\n\n## 37번 슬라이드\n\n'}).source.complete,false);
});

test('saving a quiz retains its questions, submitted answers and resume position beside another quiz', () => {
  const items = Array.from({length:10},(_value,index) => ({...question,topic:'개념 '+index,prompt:'문제 '+index}));
  const first = newQuiz('first',items,100);
  const second = newQuiz('second',items,200);
  const record = {...pdf,studyQuizzes:[first,second]};
  const graded = updateQuiz(record,'first',0,{answer:1});
  assert.deepEqual(graded.studyQuizzes[0].answers.slice(0,2),[1,null]);
  assert.equal(updateQuiz({...record,...graded},'first',0,{answer:0}),null);
  const progressed = updateQuiz({...record,...graded},'first',0,{next:true});
  const restored = restoreQuizzes({...record,...progressed});
  assert.equal(restored[0].index,1);
  assert.equal(restored[0].items.length,10);
  assert.deepEqual(restored[1],second);
});

test('generating a quiz remembers unanswered concepts and rejects the same prompt, concept or proof later', () => {
  const saved = {...pdf,...rememberQuiz(pdf,[question])};
  assert.deepEqual(restoreHistory(saved),[{topic:question.topic,prompt:question.prompt,quote:proof.quote}]);
  assert.equal(rememberQuiz(saved,[{...question,topic:'분산 학습',prompt:'다른 표현으로 묻는 문제'}]),null);
  assert.equal(rememberQuiz(saved,[{...question,topic:'간격-효과',prompt:'새로운 예시?',proof:{quote:'다른 근거'}}]),null);
});

test('missed concepts persist on their cited source and a successful reattempt clears only the current card', () => {
  const missed = applyAttempt(pdf,question,0,proof);
  assert.equal(missed.studyMisses.length,1);
  assert.equal(missed.studyMisses[0].topic,question.topic);
  assert.deepEqual(missed.studyMisses[0].choices,question.choices);
  assert.equal(missed.studyMisses[0].answer,question.answer);
  const saved = {...pdf,...missed};
  const review = {topic:question.topic,previous:question.prompt};
  const followup = {...question,prompt:'시험까지 사흘 남았을 때 적절한 복습 계획은?'};
  assert.equal(applyAttempt(saved,followup,1,proof),null);
  const again = applyAttempt(saved,followup,0,proof,review);
  assert.equal(again.studyMisses.length,1);
  assert.equal(again.studyMisses[0].prompt,followup.prompt);
  assert.equal(applyAttempt({...saved,...again},followup,1,proof,review),null);
  const cleared = applyAttempt(saved,question,1,proof,review);
  assert.deepEqual(cleared.studyMisses,[]);
  assert.equal(restoreHistory({...saved,...cleared})[0].topic,question.topic);
  assert.deepEqual(restoreMisses({...saved,body:'바뀐 본문'}),[]);
  assert.deepEqual(restoreMisses(saved),missed.studyMisses);
});

test('legacy cards can still be reviewed and keep the concept in history after clearance', () => {
  const legacy = {topic:question.topic,prompt:question.prompt,...proof};
  const saved = {...pdf,studyMisses:[legacy]};
  assert.deepEqual(restoreMisses(saved),[legacy]);
  const review = {topic:legacy.topic,previous:legacy.prompt,...proof};
  assert.equal(createPacket(saved,review).sources[0].page,2);
  const followup = {...question,prompt:'다른 사례에 적용하면 어떤 방법이 알맞을까요?'};
  const cleared = applyAttempt(saved,followup,question.answer,proof,review);
  assert.deepEqual(cleared.studyMisses,[]);
  assert.deepEqual(createPacket({...saved,...cleared}).usedTopics,[question.topic]);
  const slides = {...pdf,kind:'presentation',body:'## 1번 슬라이드\n\n'+proof.quote,studyMisses:[{...legacy,page:null}]};
  assert.equal(restoreMisses(slides).length,1);
  assert.equal(createPacket(slides,{...review,page:null}).sources[0].page,null);
});
