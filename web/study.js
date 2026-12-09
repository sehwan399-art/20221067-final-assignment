(() => {
  'use strict';

  const {pages} = typeof module === 'object' ? require('./library-intelligence.js') : window.DropIntelligence;
  const readable = record => record && !record.demo && !record.deletedAt && record.status !== 'reading' && Boolean(record.body?.trim());
  const key = text => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
  const short = (value, max) => typeof value === 'string' && Boolean(value.trim()) && value.length <= max;
  const maxSourceLength = 1600;
  const quizCount = 10;
  const questionsPerRequest = 4;
  const maxBatchLength = 15000;
  const maxBatchParts = 100;
  const interruptedStream = code => code==='incomplete' || code==='provider_timeout';

  function materialPages(record) {
    const body = record.body || '';
    if (record.kind !== 'presentation') return pages(body);
    return pages(body.replace(/^##\s+(\d+)번 슬라이드[ \t]*$/gm,'## $1페이지'));
  }

  function proofPages(record,proof) {
    return proof.page===null ? pages(record.body) : materialPages(record);
  }

  function boundedText(text, budget) {
    let piece = text.slice(0,Math.min(maxSourceLength,budget));
    while (piece && JSON.stringify(piece).length - 2 > budget) {
      piece = piece.slice(0,Math.floor(piece.length*budget/(JSON.stringify(piece).length-2)));
    }
    if (/[\uD800-\uDBFF]$/.test(piece)) piece = piece.slice(0,-1);
    return piece;
  }

  function toExcerpt({title,role,text,section}) {
    return {title,role,text,section};
  }

  function groupSources(sources) {
    const groups = [[]];
    let length = 2;
    for (const source of sources) {
      const size = JSON.stringify(toExcerpt(source)).length+1;
      if (length+size > maxBatchLength || groups.at(-1).length === maxBatchParts) {
        groups.push([]);
        length = 2;
      }
      groups.at(-1).push(source);
      length += size;
    }
    return groups;
  }

  function boundedTopics(topics) {
    const titles = [];
    let remaining = 5999;
    for (const topic of topics) {
      remaining -= JSON.stringify(topic).length+1;
      if (remaining<0 || titles.length===120) break;
      titles.push(topic);
    }
    return titles;
  }

  function createPacket(record, review) {
    if (!readable(record)) return null;
    const title = record.title.trim().replace(/\s+/g,' ').slice(0,100) || '이름 없는 자료';
    const history = restoreHistory(record);
    const parts = [];
    const document = review ? proofPages(record,review) : materialPages(record);
    const slideHeadings = !review && record.kind==='presentation' ? record.body.match(/^##\s+\d+번 슬라이드[ \t]*$/gm) : null;
    const unreadSlides = slideHeadings && document.filter(part=>part.page).length<slideHeadings.length;
    for (const {page,text} of document) {
      let remaining = text.trim();
      while (remaining) {
        const piece = boundedText(remaining,maxSourceLength);
        if (!piece) break;
        parts.push({page,text:piece});
        remaining = remaining.slice(piece.length).trimStart();
      }
    }
    if (review) {
      const preferred = parts.findIndex(part => part.page === review.page && part.text.includes(review.quote));
      if (preferred > 0) parts.unshift(...parts.splice(preferred,1));
    }
    if (!parts.length) return null;
    const sections = Math.min(3,parts.length);
    const whole = groupSources(parts.map(({page,text},index)=>({
      id:record.id,title,role:'material',page,text,section:Math.floor(index*sections/parts.length)+1,
    })));
    const batches = review ? whole.slice(0,1) : whole;
    const sources = batches.flat();
    let usedTopics = [];
    if (!review) {
      const relevant = new Set(history.filter(item => sources.some(source => source.text.includes(item.quote))));
      const ordered = [...history].reverse().sort((a,b) => Number(relevant.has(b))-Number(relevant.has(a)));
      usedTopics = boundedTopics(ordered.map(item=>item.topic));
    }
    const source = {id:record.id,body:record.body,partial:Boolean(record.partial),complete:!record.partial && !unreadSlides && batches.length===whole.length,
      history:JSON.stringify(history)};
    return {sources,batches,source,review,usedTopics,surveyed:[],quizItems:[],quizBatchSize:questionsPerRequest};
  }

  function hasQuote(parts, proof) {
    return short(proof?.quote,240) && parts.some(({page,text}) => page === proof.page && text.includes(proof.quote));
  }

  function validProof(record, proof) {
    return readable(record) && proof && hasQuote(proofPages(record,proof),proof);
  }

  function validQuestion(item) {
    return Array.isArray(item.choices) && item.choices.length === 4 &&
      item.choices.every(choice => short(choice,160) && key(choice)) && new Set(item.choices.map(key)).size === 4 &&
      Number.isInteger(item.answer) && item.answer >= 0 && item.answer < 4 && short(item.explanation,600);
  }

  function storedQuestion({topic,prompt,choices,answer,explanation,proof}) {
    return {topic,prompt,choices:[...choices],answer,explanation,proof:{page:proof.page,quote:proof.quote}};
  }

  function newQuiz(id,items,createdAt) {
    return {id,createdAt,items:items.map(storedQuestion),index:0,answers:Array(items.length).fill(null)};
  }

  function restoreQuizzes(record) {
    if (!Array.isArray(record.studyQuizzes)) return [];
    const seen = new Set();
    const validItem = item => short(item?.topic,80) && short(item.prompt,240) && validQuestion(item) &&
      short(item.proof?.quote,240) && (item.proof.page===null || Number.isSafeInteger(item.proof.page) && item.proof.page>0);
    return record.studyQuizzes.flatMap(quiz => {
      if (!/^[\w-]{1,96}$/.test(quiz?.id || '') || typeof quiz.id!=='string' || seen.has(quiz.id) ||
          !Number.isFinite(quiz.createdAt) || !Array.isArray(quiz.items) || quiz.items.length!==quizCount || !quiz.items.every(validItem) ||
          !Number.isInteger(quiz.index) || quiz.index<0 || quiz.index>quiz.items.length ||
          !Array.isArray(quiz.answers) || quiz.answers.length!==quiz.items.length || quiz.answers.some((value,index) => {
            if (value===null) return index<quiz.index;
            return index>quiz.index || !Number.isInteger(value) || value<0 || value>3;
          })) return [];
      seen.add(quiz.id);
      return [{id:quiz.id,createdAt:quiz.createdAt,items:quiz.items.map(storedQuestion),index:quiz.index,answers:[...quiz.answers]}];
    });
  }

  function updateQuiz(record,id,index,{answer,next}) {
    if (!record || record.deletedAt) return null;
    const quizzes = restoreQuizzes(record);
    const quiz = quizzes.find(item=>item.id===id);
    if (!quiz || quiz.index!==index || index>=quiz.items.length) return null;
    if (next) {
      if (quiz.answers[index]===null) return null;
      quiz.index++;
    } else {
      if (quiz.answers[index]!==null || !Number.isInteger(answer) || answer<0 || answer>3) return null;
      quiz.answers[index]=answer;
    }
    return {studyQuizzes:quizzes};
  }

  function restoreMisses(record) {
    if (!Array.isArray(record.studyMisses) || !record.studyMisses.length) return [];
    const parts = materialPages(record);
    const unnumbered = record.kind==='presentation' ? pages(record.body) : parts;
    const seen = new Set();
    return record.studyMisses.filter(item => {
      if (!short(item?.topic,80) || !key(item.topic) || !short(item.prompt,240) ||
          !hasQuote(item.page===null ? unnumbered : parts,item)) return false;
      const topic = key(item.topic);
      if (seen.has(topic)) return false;
      seen.add(topic);
      return true;
    }).map(item => {
      const {topic,prompt,page,quote,choices,answer,explanation} = item;
      return {topic,prompt,page,quote,...(validQuestion(item) ? {choices,answer,explanation} : {})};
    });
  }

  function restoreHistory(record) {
    const saved = Array.isArray(record.studyHistory) ? record.studyHistory : [];
    const history = new Map();
    for (const item of [...saved,...restoreMisses(record)]) {
      if (!short(item?.topic,80) || !key(item.topic) || !short(item.prompt,240) || !key(item.prompt) ||
          !short(item.quote,240) || !key(item.quote)) continue;
      const topic = key(item.topic);
      if (!history.has(topic)) history.set(topic,{topic:item.topic,prompt:item.prompt,quote:item.quote});
    }
    return [...history.values()];
  }

  function rememberQuiz(record, items) {
    const history = restoreHistory(record);
    const fields = ['topic','prompt','quote'];
    const seen = fields.map(field => new Set(history.map(item=>key(item[field]))));
    const entries = items.map(({topic,prompt,proof}) => ({topic,prompt,quote:proof.quote}));
    for (const entry of entries) {
      const keys = fields.map(field => key(entry[field]));
      if (keys.some((value,index) => seen[index].has(value))) return null;
      keys.forEach((value,index)=>seen[index].add(value));
    }
    return {studyHistory:[...history,...entries]};
  }

  function applyAttempt(record, question, choice, proof, review) {
    if (!validProof(record,proof)) return null;
    const misses = restoreMisses(record);
    const previous = misses.find(item => key(item.topic) === key(question.topic));
    if (review && previous?.prompt !== review.previous) return null;
    const remaining = misses.filter(item => item !== previous);
    if (choice === question.answer) return review ? {studyMisses:remaining,studyHistory:restoreHistory(record)} : null;
    const {topic,prompt,choices,answer,explanation} = question;
    return {studyMisses:[{topic,prompt,choices,answer,explanation,page:proof.page,quote:proof.quote},...remaining],
      ...(review ? {studyHistory:restoreHistory(record)} : {})};
  }

  function create({list,get,patch,request,message,openProof,makeId,escape}) {
    let root;
    const state = {quizId:'',search:'',preview:null,result:null,busy:'',error:null};
    const records = () => list().filter(readable).sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0));
    const esc = escape;
    const disabled = () => state.busy ? ' disabled' : '';
    const topicKey = (id,topic) => id+'|'+key(topic);
    const misses = () => records().flatMap(record => restoreMisses(record).map(item => ({id:record.id,title:record.title,...item})));
    const button = (text,action,extra='',primary=false) => '<button type="button" class="button'+(primary?' primary':'')+'" data-study="'+action+'"'+disabled()+extra+'>'+text+'</button>';
    const proofPage = (record,page) => record?.kind==='presentation' ? page+'번 슬라이드' : page+'쪽';

    function renderSavedQuizzes() {
      const quizzes = list().filter(record=>!record.deletedAt && !record.demo).flatMap(record=>
        restoreQuizzes(record).map((quiz,index)=>({record,quiz,round:index+1})));
      quizzes.sort((a,b)=>b.quiz.createdAt-a.quiz.createdAt);
      const cards = quizzes.map(({record,quiz,round}) => {
        const title = record.title+' '+round+'회차';
        const complete = quiz.index===quiz.items.length;
        const count = quiz.answers.filter(Number.isInteger).length;
        const action = complete ? '결과 보기' : '이어 풀기';
        return '<li><div><strong>'+esc(record.title)+'</strong><small>'+round+'회차 · '+count+'/'+quiz.items.length+'문제 풀이'+
          (complete?' 완료':'')+'</small></div>'+button(action,'resume',' data-record="'+esc(record.id)+
          '" data-quiz="'+esc(quiz.id)+'" aria-label="'+esc(title+' '+action)+'"')+'</li>';
      });
      return '<section class="study-panel" aria-labelledby="study-saved-title"><h2 id="study-saved-title">저장한 문제</h2>'+
        (cards.length?'<ul class="study-review study-saved-list">'+cards.join('')+'</ul>':
          '<p class="study-muted">문제를 만들면 여기서 다시 이어 풀 수 있어요.</p>')+'</section>';
    }

    function quizChoices() {
      const all = records();
      const value = state.search.normalize('NFKC').trim().toLowerCase();
      const shown = all.filter(record => !value || (record.title+' '+(record.filename||'')).normalize('NFKC').toLowerCase().includes(value));
      return shown.length ? shown.map(record => {
        const chosen = state.quizId === record.id;
        const id = esc(record.id);
        return '<label class="study-file"><input type="radio" name="study-material" id="study-file-'+id+'" data-study-file="'+id+'"'+
          (chosen?' checked':'')+disabled()+'><span>'+esc(record.title)+'</span></label>';
      }).join('') : '<p class="study-muted">'+(value?'이 이름과 일치하는 자료가 없어요.':'먼저 넣기에서 강의 자료나 필기를 저장해 주세요.')+'</p>';
    }

    function proofButton(proof,label) {
      const index = state.result.proofs.indexOf(proof);
      const source = list().find(record=>record.id===proof.id);
      return button(label+(proof.page?' · '+proofPage(source,proof.page):''),'proof',' data-proof="'+index+'"');
    }

    function renderPreview(packet) {
      const record = list().find(item=>item.id===packet.source.id);
      const scope = packet.review ? '아래 발췌를 연결된 ChatGPT에 보냅니다.' : packet.source.complete ?
        '읽힌 본문 전체를 출제 범위로 사용해요.' : '현재 읽을 수 있는 본문 전체를 사용해요. 일부 페이지나 슬라이드의 글자를 읽지 못했어요.';
      const submit = state.error && (packet.surveyed.length || packet.quizItems.length) ? '이어서 출제' : 'ChatGPT에 보내기';
      return '<h2 id="study-output-title" tabindex="-1">보낼 내용 확인</h2>'+
        '<p class="study-muted">'+scope+(packet.batches.length>1?' ChatGPT가 본문을 '+packet.batches.length+
          '개 구간으로 나눠 확인한 뒤 10문제를 만들어요.':'')+(!packet.review ?
          ' 문항은 한 번에 최대 '+questionsPerRequest+'개씩 생성해요.':'')+'</p>'+
        (packet.review?'<p>다시 풀 개념 · '+esc(packet.review.topic)+'</p>':'')+
        '<div class="study-excerpts">'+(packet.review?'<details><summary>이전 문제 · 다시 출제할 때 함께 보내는 내용</summary><blockquote>'+
          esc(packet.review.previous)+'</blockquote></details>':'')+(packet.usedTopics.length?'<details><summary>출제에서 제외할 개념 '+
          packet.usedTopics.length+'개 · 함께 전송</summary><blockquote>'+esc(packet.usedTopics.join('\n'))+'</blockquote></details>':'')+
          packet.sources.map(source => '<details><summary>'+esc('시험 자료 · '+source.title)+
          (source.page?' · '+proofPage(record,source.page):'')+'</summary><blockquote>'+esc(source.text)+'</blockquote></details>').join('')+'</div>'+
        '<div class="study-actions">'+button(submit,'send',' id="study-send"',true)+button('돌아가기','cancel')+'</div>';
    }

    function renderQuiz(result) {
      const item = result.items[result.index];
      const graded = result.grade;
      if (!item) {
        return '<h2 id="study-output-title" tabindex="-1">연습 완료</h2><p><strong>'+result.correct+'/'+
          result.items.length+'문제 정답</strong></p><p class="study-muted">틀린 개념은 오답 복습에서 다시 풀 수 있어요.</p>';
      }
      const title = result.review ? '오답 다시 풀기' : '문제 '+(result.index+1)+' / '+result.items.length;
      return '<h2 id="study-output-title" tabindex="-1">'+title+'</h2><p class="study-question">'+esc(item.prompt)+'</p>'+
        '<form data-study-grade><fieldset'+(graded || state.busy ? ' disabled':'')+'><legend class="study-hidden">선택지</legend>'+
        item.choices.map((choice,i)=>'<label class="study-option"><input type="radio" name="study-answer" value="'+i+'"'+
          (graded?.choice===i?' checked':'')+' required><span>'+esc(choice)+'</span></label>').join('')+
        '</fieldset>'+(!graded?'<button class="button primary" type="submit"'+disabled()+'>답안 제출</button>':'')+'</form>'+
        (graded ? '<div class="study-feedback" id="study-feedback" tabindex="-1"><h3>'+graded.label+'</h3><p><strong>정답</strong> '+
          esc(item.choices[item.answer])+'</p><p>'+esc(item.explanation)+'</p><blockquote>'+esc(item.proof.quote)+'</blockquote>'+
          '<div class="study-actions">'+proofButton(item.proof,'강의자료 원문')+
          button(result.index+1<result.items.length?'다음 문제':'결과 보기','next','',true)+'</div></div>' : '');
    }

    function output() {
      if (state.preview) return renderPreview(state.preview);
      if (state.result?.items.length) return renderQuiz(state.result);
      if (state.result) return '<h2 id="study-output-title" tabindex="-1">'+(state.result.review?'복습 문제의 근거를 찾지 못했어요':
        '새 개념 10개를 찾기 어려워요')+'</h2><p>본문이 더 구체적인 자료를 골라 다시 시도해 주세요.</p>';
      return '<h2 id="study-output-title" tabindex="-1">아직 만든 문제가 없어요</h2><p class="study-muted">'+
        '강의자료를 고르고 객관식 문제를 풀어보세요. 답을 낸 뒤 원문에서 근거를 확인할 수 있어요.</p>';
    }

    function draw(focus) {
      if (!root?.isConnected) return;
      const activeId = root.contains(document.activeElement) ? document.activeElement.id : '';
      const reviewCards = misses();
      const messageText = state.error?.text || state.busy || '';
      root.innerHTML = '<div class="study-heading"><h1>시험 연습</h1><p>강의자료에서 새로운 개념으로 객관식 10문제를 만들고, 틀린 문제를 복습해요.</p></div>'+
        '<div class="study-grid"><div class="study-input"><section class="study-panel" aria-labelledby="study-selection-title">'+
        '<h2 id="study-selection-title">시험 범위 자료</h2>'+
        '<label for="study-search">자료 이름으로 찾기</label><input id="study-search" class="text-input" type="search" value="'+
        esc(state.search)+'" placeholder="강의자료 또는 필기"'+disabled()+'><p class="study-muted">선택 '+Number(Boolean(state.quizId))+' / 1</p>'+
        '<div id="study-picker-results" class="study-picker">'+quizChoices()+'</div>'+
        button('보낼 내용 확인','preview',' id="study-prepare"',true)+'</section>'+renderSavedQuizzes()+
        '<section class="study-panel" aria-labelledby="study-review-title"><h2 id="study-review-title">오답 복습 <span>'+reviewCards.length+'</span></h2>'+
          (reviewCards.length?'<ul class="study-review">'+reviewCards.map(item=>'<li><div><strong>'+esc(item.topic)+'</strong><small>'+esc(item.title)+
            '</small></div>'+button('다시 풀기','review',' data-review="'+esc(topicKey(item.id,item.topic))+'" aria-label="'+esc(item.topic)+' 다시 풀기"')+'</li>').join('')+'</ul>':
            '<p class="study-muted">틀린 문제가 생기면 여기서 다시 풀 수 있어요.</p>')+'</section></div>'+
        '<section class="study-panel study-output" aria-label="공부 결과"><div class="study-status" role="status">'+esc(messageText)+
        (state.error?.settings?' <button type="button" class="text-link" data-action="settings">AI 연결 설정</button>':'')+'</div>'+output()+'</section></div>';
      if (focus || activeId) document.getElementById(focus || activeId)?.focus({preventScroll:!focus});
    }

    const setError = (text,settings=false) => {state.error={text,settings};};
    const reset = () => {state.preview=null;state.result=null;state.error=null;};

    function prepare(review) {
      const packet = createPacket(records().find(record=>record.id===state.quizId),review);
      if (!packet) {
        setError('본문이 있는 시험 자료를 1개 골라주세요.');
        return draw();
      }
      state.error = null;
      state.preview = packet;
      draw('study-output-title');
    }

    function sameScope(record,packet) {
      if (!readable(record) || record.body !== packet.source.body || Boolean(record.partial) !== packet.source.partial) return false;
      if (!packet.review) return JSON.stringify(restoreHistory(record)) === packet.source.history;
      return restoreMisses(record).some(item => item.topic === packet.review.topic && item.prompt === packet.review.previous &&
        item.quote === packet.review.quote && item.page === packet.review.page);
    }

    function startQuiz(items,review) {
      return {items,proofs:items.map(item=>item.proof),index:0,correct:0,grade:null,review};
    }

    function savedResult(record,quiz) {
      const items = quiz.items.map(item=>({...item,proof:{...item.proof,id:record.id}}));
      const result = startQuiz(items);
      result.saved = {recordId:record.id,quizId:quiz.id};
      result.index = quiz.index;
      result.correct = quiz.answers.filter((choice,index)=>choice===items[index].answer).length;
      const choice = quiz.answers[quiz.index];
      if (Number.isInteger(choice)) {
        const item = items[quiz.index];
        const inReview = choice!==item.answer && restoreMisses(record).some(miss=>key(miss.topic)===key(item.topic));
        result.grade = {choice,label:choice===item.answer ? '정답이에요.' : inReview ? '오답 복습에 저장했어요.' : '오답이에요.'};
      }
      return result;
    }

    function connectProofs(res,sources,count) {
      if (!Array.isArray(res.items) || res.items.length>count) {
        throw new Error('invalid_study_result');
      }
      return res.items.map(item=>{
        const proof = item?.proof;
        const source = Number.isInteger(proof?.source) ? sources[proof.source-1] : null;
        if (!source || !short(proof.quote,240) || !key(proof.quote) || !source.text.includes(proof.quote) ||
            !short(item.topic,80) || !key(item.topic) || !short(item.prompt,240) || !key(item.prompt) || !validQuestion(item)) {
          throw new Error('invalid_study_result');
        }
        return {...item,proof:{id:source.id,page:source.page,quote:proof.quote}};
      });
    }

    async function quizSources(packet) {
      if (packet.batches.length===1) return packet.sources;
      for (let index=packet.surveyed.length; index<packet.batches.length; index++) {
        if (!sameScope(await get(packet.source.id),packet)) throw new Error('study_changed');
        state.busy = '전체 범위 확인 중 · '+(index+1)+' / '+packet.batches.length+' 구간';
        draw();
        const batch = packet.batches[index];
        const input = {mode:'survey',consent:true,excerpts:batch.map(toExcerpt),usedTopics:packet.usedTopics};
        let response;
        try { response = await request(input); }
        catch (error) {
          if (!interruptedStream(error.message)) throw error;
          if (!sameScope(await get(packet.source.id),packet)) throw new Error('study_changed');
          state.busy = (index+1)+'번째 구간의 응답이 중단되어 다시 확인하고 있어요…';
          draw();
          response = await request(input);
        }
        if (!Array.isArray(response.items) || response.items.length>12) throw new Error('invalid_study_result');
        const candidates = response.items.map(item => {
          const source = Number.isInteger(item?.source) ? batch[item.source-1] : null;
          if (!source || !short(item.topic,80) || !key(item.topic) || !short(item.quote,240) || !key(item.quote) ||
              !source.text.includes(item.quote)) throw new Error('invalid_study_result');
          return {topic:item.topic,source:{...source,text:item.quote}};
        });
        packet.surveyed.push(candidates);
      }
      const topics = new Set(packet.usedTopics.map(key));
      const quotes = new Set();
      const sources = [];
      // Take turns between batches so the last part of the document can contribute evidence.
      for (let offset=0; offset<12; offset++) {
        for (const candidates of packet.surveyed) {
          const item = candidates[offset];
          if (!item || topics.has(key(item.topic)) || quotes.has(key(item.source.text))) continue;
          topics.add(key(item.topic));
          quotes.add(key(item.source.text));
          sources.push(item.source);
        }
      }
      return groupSources(sources)[0];
    }

    async function requestQuiz(packet,sources) {
      const id = packet.source.id;
      const excerpts = sources.map(toExcerpt);
      if (!sameScope(await get(id),packet)) throw new Error('study_changed');
      if (packet.batches.length>1 && sources.length<quizCount) return [];
      if (packet.review) {
        const {topic,previous} = packet.review;
        state.busy = '복습 문제를 만들고 있어요…';
        draw();
        return connectProofs(await request({mode:'quiz',consent:true,excerpts,review:{topic,previous}}),sources,1);
      }

      let retried = false;
      while (packet.quizItems.length<quizCount) {
        if (!sameScope(await get(id),packet)) throw new Error('study_changed');
        const count = Math.min(packet.quizBatchSize,quizCount-packet.quizItems.length);
        state.busy = '문제 생성 중 · '+packet.quizItems.length+' / '+quizCount+'문항 확인';
        draw();
        const usedTopics = boundedTopics([...packet.quizItems.map(item=>item.topic),...packet.usedTopics]);
        let res;
        try {
          res = await request({mode:'quiz',consent:true,excerpts,usedTopics,count});
        } catch (error) {
          if ((interruptedStream(error.message) || error.message==='invalid_study_result') && !retried) {
            packet.quizBatchSize = Math.max(1,Math.floor(count/2));
            retried = true;
            continue;
          }
          if (error.message==='invalid_study_result' && packet.quizItems.length) throw new Error('study_incomplete');
          throw error;
        }
        const record = await get(id);
        if (!sameScope(record,packet)) throw new Error('study_changed');
        const generated = connectProofs(res,sources,count);
        if (!generated.length) {
          if (!packet.quizItems.length) return [];
          throw new Error('study_incomplete');
        }
        const previousCount = packet.quizItems.length;
        for (const item of generated) {
          if (rememberQuiz(record,[...packet.quizItems,item])) packet.quizItems.push(item);
        }
        if (packet.quizItems.length===previousCount) throw new Error(previousCount ? 'study_incomplete' : 'study_repeat');
        retried = false;
      }
      return packet.quizItems;
    }

    async function send() {
      const packet = state.preview;
      if (!packet || state.busy) return;
      state.busy = packet.review ? '복습 문제를 만들고 있어요…' : '새로운 객관식 10문제를 만들고 있어요…';
      state.error = null;
      draw();
      try {
        const id = packet.source.id;
        if (!sameScope(await get(id),packet)) throw new Error('study_changed');
        const sources = await quizSources(packet);
        const items = await requestQuiz(packet,sources);
        const record = await get(id);
        if (!sameScope(record,packet)) throw new Error('study_changed');
        const result = startQuiz(items,packet.review);
        if (!packet.review && result.items.length) {
          const updates = rememberQuiz(record,result.items);
          if (!updates) throw new Error('study_repeat');
          const quiz = newQuiz(makeId(),result.items,Date.now());
          const saved = await patch(id,current => sameScope(current,packet) ? {
            ...updates,studyQuizzes:[...restoreQuizzes(current),quiz],
          } : null);
          if (!saved) throw new Error('study_changed');
          state.result = savedResult(saved,quiz);
        } else state.result = result;
        state.preview = null;
      } catch (error) {
        if (error.message==='study_changed') state.preview = null;
        const settings = ['disconnected','unverified','reauth_required','limited','ineligible','permission_required','model_unavailable'].includes(error.message);
        let detail = message(error.message);
        if (error.message==='study_incomplete' || interruptedStream(error.message) && packet.quizItems.length) {
          detail = '확인한 문항 '+packet.quizItems.length+'개를 유지했어요. 이어서 출제하면 부족한 문항만 요청해요.';
        } else if ((error.message==='invalid_study_result' || interruptedStream(error.message)) && packet.batches.length>1) {
          if (packet.surveyed.length<packet.batches.length) {
            detail = (packet.surveyed.length+1)+'번째 구간의 응답이 끝나지 않았어요. 다시 보내면 이 구간부터 확인해요.';
          } else if (interruptedStream(error.message)) {
            detail = '자료 검토를 마쳤어요. 이어서 출제하면 문제 생성부터 다시 시도해요.';
          }
        }
        setError(detail,settings);
      } finally {
        state.busy = '';
        draw(state.preview ? 'study-send' : 'study-output-title');
      }
    }

    async function grade(form) {
      const result = state.result;
      const item = result?.items[result.index];
      const selected = new FormData(form).get('study-answer');
      if (selected === null || !item || state.busy || result.grade) return;
      const choice = Number(selected);
      const correct = choice === item.answer;
      state.busy = '답안을 확인하고 있어요…';
      state.error = null;
      draw();
      try {
        if (result.saved) {
          await persistProgress(result,{answer:choice},record=>correct ? null : applyAttempt(record,item,choice,item.proof));
        } else {
          const saved = await patch(item.proof.id,record=>applyAttempt(record,item,choice,item.proof,result.review));
          if (!saved) throw new Error('study_changed');
          result.correct += Number(correct);
          result.grade = {choice,label:correct ? '정답이에요. 복습 목록에서 완료했어요.' : '오답 복습에 저장했어요.'};
        }
      } catch (error) {
        setError(error.message==='study_changed' ? message('study_changed') : '답안을 저장하지 못했어요. 다시 시도해 주세요.');
      } finally {
        state.busy = '';
        draw(state.result?.grade ? 'study-feedback' : undefined);
      }
    }

    async function persistProgress(result,change,missesForRecord=()=>null) {
      const {recordId,quizId} = result.saved;
      const record = await patch(recordId,current=>{
        const progress = updateQuiz(current,quizId,result.index,change);
        return progress ? {...progress,...missesForRecord(current)} : null;
      });
      if (!record) throw new Error('study_changed');
      const quiz = record.studyQuizzes.find(item=>item.id===quizId);
      state.result = savedResult(record,quiz);
    }

    async function advance() {
      const result = state.result;
      if (!result?.grade) return;
      if (!result.saved) {
        result.index++;
        result.grade=null;
        return draw('study-output-title');
      }
      state.busy = '풀이 위치를 저장하고 있어요…';
      try {
        await persistProgress(result,{next:true});
        state.error = null;
      } catch {
        setError('풀이 위치를 저장하지 못했어요. 저장한 문제를 다시 열어 주세요.');
      } finally {
        state.busy = '';
        draw('study-output-title');
      }
    }

    async function handle(action,element) {
      if (state.busy) return;
      switch (action) {
        case 'preview': prepare(); break;
        case 'cancel': state.preview=null;state.error=null;draw('study-prepare');break;
        case 'send': await send();break;
        case 'resume': {
          const record = await get(element.dataset.record);
          const quiz = record && !record.deletedAt && restoreQuizzes(record).find(item=>item.id===element.dataset.quiz);
          if (!quiz) {setError('저장한 문제를 찾지 못했어요.');return draw();}
          reset();
          state.quizId = record.id;
          state.search = '';
          state.result = savedResult(record,quiz);
          draw('study-output-title');
          break;
        }
        case 'review': {
          const item = misses().find(miss=>topicKey(miss.id,miss.topic)===element.dataset.review);
          if (!item) return;
          state.quizId = item.id;
          state.search = '';
          reset();
          const review = {topic:item.topic,previous:item.prompt,page:item.page,quote:item.quote};
          if (validQuestion(item)) {
            const proof = {id:item.id,page:item.page,quote:item.quote};
            state.result = startQuiz([{...item,proof}],review);
            draw('study-output-title');
          } else prepare(review);
          break;
        }
        case 'next': await advance();break;
        case 'proof': {
          const proof = state.result?.proofs[Number(element.dataset.proof)];
          if (proof && validProof(await get(proof.id),proof)) await openProof(proof);
          else {setError(message('study_changed'));draw();}
          break;
        }
      }
    }

    function mount(element) {
      root = element;
      if (!root) return;
      root.onclick = event => {
        const button = event.target.closest('[data-study]');
        if (button) handle(button.dataset.study,button).catch(()=>{setError('공부 기록을 읽지 못했어요. 다시 시도해 주세요.');draw();});
      };
      root.onchange = event => {
        const {studyFile} = event.target.dataset;
        if (!studyFile) return;
        state.quizId=studyFile;
        reset();
        draw();
      };
      root.oninput = event => {
        if (event.target.id!=='study-search') return;
        state.search = event.target.value;
        root.querySelector('#study-picker-results').innerHTML = quizChoices();
      };
      root.onsubmit = event => {
        if (!event.target.matches('[data-study-grade]')) return;
        event.preventDefault();
        grade(event.target);
      };
      draw();
    }

    return {mount,refresh:()=>draw()};
  }

  const api = {create,createPacket,validProof,applyAttempt,restoreMisses,restoreHistory,rememberQuiz,newQuiz,restoreQuizzes,updateQuiz};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.DropStudy = api;
})();
