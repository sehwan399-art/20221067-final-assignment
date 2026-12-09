(() => {
  'use strict';
  const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
  const main=$('#main'),overlay=$('#overlay-root'),menu=$('#app-menu');
  let loginOutcome;
  const state={records:[],demo:false,view:'add',query:'',kind:'all',category:'all',scope:'all',sort:'newest',layout:'grid',limit:18,detail:null,tab:'original',bodyQuery:'',quickIndex:0,modal:null,layer:0,processing:[],map:null,collections:[],lastFocus:null};
  let closeTimer=null,pendingNote=null,draftTimer=null,dragDepth=0,routeReady=false;
  const urls=new Map(),inflight=new Map();
  const autoKey = 'dmi.autoOrganize';
  const watchKey = 'dmi.searchWatches';
  let watches = [];
  let evidenceFocus = null;
  let latestIntakeId = null;
  let fileIntake = Promise.resolve();
  let detailFind;
  let recordOpenRequest = 0;
  function releaseDetailFind() {
    detailFind?.destroy();
    detailFind = null;
  }
  function autoEnabled() {
    try { return localStorage.getItem(autoKey) === 'on'; }
    catch { return false; }
  }

  const organizer = DropIntelligence.createOrganizer({
    store:DropStore, enabled:autoEnabled, request:DropPlanUI.organize, publish:publishOrganization,
    status:DropPlanUI.status,
    recoverInterrupted:Boolean(navigator.locks),
    exclusive:job => navigator.locks ? navigator.locks.request('drop-organize',job) : job(),
  });
  function publishOrganization(record) {
    const found = state.records.findIndex(item => item.id === record.id);
    if (found < 0) return;
    state.records[found] = record;
    if (state.detail === record.id) {
      const panel = $('#organization-panel',overlay);
      if (panel) panel.innerHTML = organizationSummary(record);
      const label = $('[data-detail-category]',overlay);
      if (label) label.textContent = groupOf(record).name;
      const select = $('#detail-category',overlay);
      if (select && !select.disabled) select.value = categoryId(record);
    }
    refreshDataView();
  }

  function runOrganizer(options) {
    organizer.run(options).catch(() => toast('자동 정리 상태를 읽지 못했어요.','error'));
  }

  function saveAutoPreference(on) {
    try { localStorage.setItem(autoKey,on?'on':'off'); }
    catch { toast('이 브라우저에 설정을 저장하지 못했어요.','error'); return false; }
    return true;
  }

  function toggleAutoOrganization(button) {
    const on = !autoEnabled();
    if (!saveAutoPreference(on)) return;
    button.setAttribute('aria-checked',String(on));
    refreshDataView();
    if (on) runOrganizer();
  }

  function organizationLabel(record) {
    const job = record.organization;
    if (!job) return '';
    if (job.state === 'ready') return 'AI 정리 완료';
    if (job.state === 'held') return 'AI 정리 보류';
    if (job.state === 'running') return Date.now()-job.startedAt > 130000 ? 'AI 정리 중단' : 'AI 정리 중';
    return 'AI 정리 대기';
  }

  function canReadAgain(record) {
    return record.status === 'stored' && record.kind !== 'link' &&
      (record.mime === 'application/pdf' || /\.(pdf|png|jpe?g|webp|gif|bmp|avif|heic|heif|tiff?|txt|md|csv|tsv|docx?|pptx?|ppsx?|xlsx?|hwpx?|od[pts]|rtf|html?|srt|vtt)$/i.test(record.filename));
  }

  const previewable = record => /\.(hwpx?|pptx?|ppsx?|odp|doc|rtf|heic|heif|tiff?)$/i.test(record.filename);

  async function readSavedFile(record, organize) {
    const blob = await DropStore.asset(record.id);
    if (!blob) throw new Error('원본을 찾지 못했어요. 보관 상태를 확인해주세요.');
    return readRecordFile(record,new File([blob],record.filename,{type:record.mime || blob.type}),organize);
  }

  async function retryRead(value) {
    const selected = await updateRecord(value,current => !current.deletedAt &&
      (canReadAgain(current) || current.status==='ready' && previewable(current)) ? {status:'reading'} : null);
    if (!selected) return;
    publishOrganization(selected);
    let result;
    try { result = await readSavedFile(selected,!selected.body && autoEnabled()); }
    catch (error) {
      result = await updateRecord(value,{status:selected.body?'ready':'stored',warning:error.message});
    }
    if (!result) return;
    publishOrganization(result);
    if (state.detail===value) await renderDetailBody();
    if (result.organization?.state==='queued' && !result.deletedAt) runOrganizer();
    toast(result.body?'본문을 다시 읽었어요.':result.warning || '읽은 본문이 없어요. 원본은 보관했어요.');
  }

  function summaryRecovery(record) {
    if (record.demo || record.deletedAt) return '';
    const job = record.organization;
    const hasBody = Boolean(record.body?.trim());
    const enabled = autoEnabled();
    let label = organizationLabel(record);
    if (record.status === 'reading') label = '본문 읽는 중';
    else if (!enabled && (job?.state === 'queued' || (!job && hasBody))) label = '본문 읽기 완료 · 자동 정리 꺼짐';
    else if (!label) label = hasBody ? '본문 읽기 완료 · AI 요약 미요청' : '원본 저장 완료 · 읽은 본문 없음';
    const stalled = job?.state === 'running' && Date.now()-job.startedAt > 130000;
    const needsAction = record.status !== 'reading' && (hasBody || canReadAgain(record)) &&
      (!job || job.state === 'held' || stalled || (!enabled && job.state === 'queued'));
    const reason = job?.state === 'held' ? DropPlanUI.message(job.error) : !hasBody && record.status !== 'reading' ? record.warning : '';
    const setup = job?.state === 'held' &&
      ['disconnected','unverified','awaiting_login','permission_required','reauth_required','limited','ineligible'].includes(job.error);
    const actionLabel = !enabled ? '자동 정리 켜고 요약' : !hasBody ? '본문 다시 읽고 요약' :
      job ? '이 자료 다시 요약' : '이 자료 요약 시작';
    return '<div class="summary-recovery"><div class="summary-recovery-copy" role="status"><strong>'+esc(label)+'</strong>'+
      (reason ? '<small>'+esc(reason)+'</small>' : '')+'</div><div class="summary-recovery-actions">'+
      (job?.state === 'ready' && state.detail !== record.id ? '<button class="text-link" data-action="open-workflow" data-tab="summary" data-id="'+esc(record.id)+'">요약 보기</button>' : '')+
      (setup ? '<button class="text-link" data-action="settings">연결 확인</button>' : '')+
      (needsAction ? '<button class="button" data-action="recover-organization" data-id="'+esc(record.id)+'">'+actionLabel+'</button>' : '')+
      '</div></div>';
  }

  async function recoverOrganization(value) {
    const record = state.records.find(item => item.id === value && !item.deletedAt);
    if (!record || record.status === 'reading' || record.organization?.state === 'ready') return;
    if (!autoEnabled()) {
      const title = 'ChatGPT 자동 정리 켜기';
      openLayer(modalHeader(title)+'<div class="modal-body"><p><strong>'+esc(record.title)+'</strong></p>'+
        '<p>이 자료와 앞으로 넣는 자료에서 읽은 본문(자료당 최대 12,000자)과 카테고리 이름을 ChatGPT에 보내 요약과 분류를 요청해요. 원본은 PC에 보관돼요.</p>'+
        '</div><div class="modal-footer"><button class="button" data-action="close-overlay">취소</button>'+
        '<button class="button primary" data-action="confirm-auto-organization" data-id="'+esc(value)+'">켜고 요약 시작</button></div>',
      'auto-organization',false,title);
      return;
    }

    const updated = await updateRecord(value,current => {
      if (current.deletedAt || current.status === 'reading' || current.organization?.state === 'ready' ||
          (current.organization?.state === 'running' && Date.now()-current.organization.startedAt <= 130000)) return null;
      if (current.body?.trim()) return { organization:{ state:'queued' } };
      return canReadAgain(current) ? { status:'reading' } : null;
    });
    if (!updated) return;
    publishOrganization(updated);
    if (updated.status === 'reading') {
      try {
        const read = await readSavedFile(updated,true);
        if (read) {
          publishOrganization(read);
          if (state.detail === value && state.tab === 'summary') await renderDetailBody();
        }
      } catch (error) {
        const failed = await updateRecord(value,{status:'stored',warning:error.message || '본문을 다시 읽지 못했어요.'});
        if (failed) publishOrganization(failed);
      }
    }
    runOrganizer();
  }

  function organizationSummary(record) {
    const job = record.organization;
    if (job?.state !== 'ready') return summaryRecovery(record);
    return '<div class="organization-result"><h3>ChatGPT 자동 요약</h3><p>'+esc(job.summary)+'</p>'+
      (job.partial ? '<p class="settings-info">읽은 본문의 일부를 바탕으로 정리했어요.</p>' : '')+
      (job.tags?.length ? '<div class="detail-tags">'+job.tags.map(tag => '<span class="detail-tag">'+esc(tag)+'</span>').join('')+'</div>' : '')+
      (job.evidence?.length ? '<h4>근거 문장</h4><ul>'+job.evidence.map(quote => {
        const page = DropIntelligence.locateQuote(record.body,quote)?.page;
        return '<li>'+proofButton(record,quote,page,quote)+'</li>';
      }).join('')+'</ul>' : '')+'</div>';
  }

  function proofButton(record,label,page,quote='') {
    return '<button class="text-link" data-action="open-proof" data-id="'+esc(record.id)+
      '" data-page="'+esc(page || '')+'" data-quote="'+esc(quote.slice(0,250))+'">'+esc(label)+'</button>';
  }

  function renderWorkflow(record) {
    const records = state.records.filter(item => !item.deletedAt);
    const previous = record.versionOf ? records.find(item => item.id === record.versionOf)
      : DropIntelligence.versionCandidate(record,records);
    const changes = previous ? DropIntelligence.compareVersions(previous.body,record.body) : [];
    const reviews = DropIntelligence.reviewsFor(record,records);
    const matches = DropIntelligence.sourceMatches(record,records);
    const original = record.sourceMatch && records.find(item => item.id === record.sourceMatch.id);
    const proof = (item,location) => location ? '<div>'+proofButton(item,location.page ? location.page+'쪽 원문' : '원문 열기',location.page,location.text)+
      '<p>'+esc(location.text.slice(0,360))+'</p></div>' : '<p>해당 줄 없음</p>';
    const comparison = previous ? '<section class="intake-section"><h3>이전 자료와 비교</h3><p>'+
      esc(previous.title)+' · '+(record.versionOf ? '연결된 이전 버전' : '제목이 비슷한 이전본 후보')+'</p>'+
      (record.versionOf ? '<button class="text-link" data-action="unlink-version" data-id="'+esc(record.id)+'">버전 연결 해제</button>' :
        '<button class="button" data-action="link-version" data-id="'+esc(record.id)+'" data-source="'+esc(previous.id)+'">이전 버전으로 연결</button>')+
      (changes.length ? '<div class="comparison-headers"><strong>이전 자료</strong><strong>새 자료</strong></div>'+
        changes.slice(0,20).map(change => '<div class="comparison-row">'+proof(previous,change.before)+proof(record,change.after)+'</div>').join('')+
        (changes.length>20?'<p class="settings-info">변경 '+changes.length+'줄 중 20줄을 표시합니다.</p>':'')
        : '<p>읽어둔 본문에서 달라진 줄을 찾지 못했어요.</p>')+
      (previous.partial||record.partial?'<p class="settings-info">일부만 읽힌 자료가 포함되어 있어요.</p>':'')+'</section>' : '';
    const review = reviews.length ? '<section class="intake-section"><h3>재검토 후보</h3>'+
      '<p>이전 판단의 근거 문장이 읽어둔 새 본문에서 그대로 확인되지 않아요.</p>'+
      '<ul class="intake-list">'+reviews.map(({record:old,decision}) =>
        '<li><div><strong>'+esc(decision.text)+'</strong><small>'+esc(decision.quote)+'</small></div>'+
        '<div class="intake-actions">'+proofButton(old,'이전 근거',DropIntelligence.locateQuote(old.body,decision.quote)?.page,decision.quote)+
        '<button class="text-link" data-action="review-complete" data-id="'+esc(record.id)+'" data-source="'+esc(old.id)+'">검토 완료</button></div></li>').join('')+
      '</ul></section>' : '';
    const sources = (original || matches.length) ? '<section class="intake-section"><h3>이 조각의 원본</h3>'+
      (original ? '<p>'+proofButton(original,original.title,record.sourceMatch.page,record.sourceMatch.quote)+'</p>'+
        '<button class="text-link" data-action="unlink-source" data-id="'+esc(record.id)+'">원본 연결 해제</button>' :
        '<ul class="intake-list">'+matches.map(match =>
          '<li><div><strong>'+esc(match.record.title)+'</strong><small>'+esc(match.quote.slice(0,180))+'</small></div>'+
          '<div class="intake-actions">'+proofButton(match.record,match.page?match.page+'쪽 보기':'일치 문장 보기',match.page,match.quote)+
          '<button class="text-link" data-action="link-source" data-id="'+esc(record.id)+'" data-source="'+esc(match.record.id)+'">원본으로 연결</button>'+
          '</div></li>').join('')+'</ul>')+'</section>' : '';
    const decision = record.body?.trim() ? '<section class="intake-section"><h3>결정과 근거 남기기</h3>'+
      '<form id="decision-form" data-id="'+esc(record.id)+'"><label for="decision-text">내가 내린 결정</label>'+
      '<input class="text-input" id="decision-text" maxlength="300" required value="'+esc(record.decision?.text || '')+'">'+
      '<label for="decision-quote">근거 문장</label><textarea class="text-input" id="decision-quote" rows="3" maxlength="400" required '+
      'placeholder="이 자료 본문의 근거 문장을 붙여넣으세요.">'+esc(record.decision?.quote || '')+'</textarea>'+
      '<button class="button primary" type="submit">결정 저장</button>'+
      (record.decision ? '<button class="button" data-action="clear-decision" data-id="'+esc(record.id)+'">결정 삭제</button>' : '')+
      '</form></section>' : '<p>자료의 본문을 읽으면 결정의 근거를 남길 수 있어요.</p>';
    const mapButton = (record.decision || previous || original) ? '<button class="button" data-action="evidence-space" data-id="'+
      esc(record.id)+'">근거를 3D 공간에서 보기</button>' : '';
    return '<div class="detail-body workflow-detail">'+mapButton+review+comparison+sources+decision+'</div>';
  }

  function spaceRecords() {
    const records = mappedRecords();
    return evidenceFocus ? records.filter(record => evidenceFocus.ids.has(record.id)) : records;
  }

  function openEvidenceSpace(value) {
    const record = state.records.find(item => item.id === value && !item.deletedAt);
    if (!record) return;
    const previous = record.versionOf || DropIntelligence.versionCandidate(record,state.records)?.id;
    const reviews = DropIntelligence.reviewsFor(record,state.records).map(item => item.record.id);
    const related = state.records.filter(item => item.versionOf === value || item.sourceMatch?.id === value).map(item => item.id);
    evidenceFocus = { title:record.title, ids:new Set([record.id,previous,record.sourceMatch?.id,...reviews,...related].filter(Boolean)) };
    closeLayer(true);
    state.query = '';
    navigate('space');
  }

  function evidenceBanner() {
    if (!evidenceFocus) return '';
    return '<div class="demo-bar evidence-banner"><strong>'+esc(evidenceFocus.title)+'</strong><span>의 근거 자료</span>'+
      '<button data-action="leave-evidence-space">전체 공간 보기</button></div>';
  }

  async function saveDecision(form) {
    const text = $('#decision-text',form).value.trim();
    const quote = $('#decision-quote',form).value.trim();
    const record = recordById(form.dataset.id);
    if (!record || record.demo || record.deletedAt) return;
    if (!text || !DropIntelligence.locateQuote(record.body,quote)) {
      toast('이 자료에 있는 근거 문장을 그대로 붙여넣어 주세요.','error');
      return;
    }
    let updated;
    try {
      updated = await updateRecord(record.id,current => current.deletedAt ? null : { decision:{ text,quote,createdAt:Date.now() } });
    } catch {
      toast('결정을 저장하지 못했어요. 다시 시도해주세요.','error');
      return;
    }
    if (!updated) return;
    if (form.isConnected) await renderDetailBody();
    refreshDataView();
    toast('결정과 근거를 저장했어요.');
  }

  async function updateWorkflow(action, el) {
    const record = recordById(el.dataset.id);
    if (!record || record.demo || record.deletedAt) return;
    const records = state.records.filter(item => !item.deletedAt);
    let change;
    switch (action) {
      case 'link-version': {
        const candidate = DropIntelligence.versionCandidate(record,records);
        if (candidate?.id !== el.dataset.source) return;
        change = { versionOf:candidate.id };
        break;
      }
      case 'link-source': {
        const match = DropIntelligence.sourceMatches(record,records).find(item => item.record.id === el.dataset.source);
        if (!match) return;
        change = { sourceMatch:{ id:match.record.id,page:match.page,quote:match.quote } };
        break;
      }
      case 'review-complete':
        change = { reviewed:[...new Set([...(record.reviewed || []),el.dataset.source])] };
        break;
      case 'unlink-version': change = { versionOf:null }; break;
      case 'unlink-source': change = { sourceMatch:null }; break;
      case 'clear-decision': change = { decision:null }; break;
    }
    if (!change || !await updateRecord(record.id,change)) return;
    if (state.detail === record.id && state.tab === 'workflow') await renderDetailBody();
    refreshDataView();
    if (action === 'link-version') toast('이전 버전을 연결했어요.');
    if (action === 'link-source') toast('원본을 연결했어요.');
  }

  function loadWatches() {
    try {
      const saved = JSON.parse(localStorage.getItem(watchKey) || '[]');
      return Array.isArray(saved) ? saved.filter(watch => typeof watch?.id === 'string' &&
        typeof watch.query === 'string' && watch.query.length <= 300 && Number.isFinite(watch.createdAt) &&
        Array.isArray(watch.terms) && watch.terms.length <= 14 && watch.terms.every(term => typeof term === 'string')).slice(0,40) : [];
    } catch { return []; }
  }

  function restoreWorkflow(data) {
    const text = (value,length) => typeof value === 'string' ? value.slice(0,length) : '';
    const recordId = value => typeof value === 'string' && /^[A-Za-z0-9-]{1,96}$/.test(value);
    const strings = (value,limit,length) => Array.isArray(value) ? value.filter(item => typeof item === 'string')
      .slice(0,limit).map(item => item.slice(0,length)) : [];
    const restored = { ocr:data.ocr === true };
    if (data.organization?.state === 'ready' && text(data.organization.summary,2000).trim()) {
      restored.organization = { state:'ready', summary:text(data.organization.summary,2000),
        tags:strings(data.organization.tags,8,48), evidence:strings(data.organization.evidence,4,400)
          .filter(quote => quote.trim() && data.body.includes(quote)), partial:data.organization.partial === true };
    }
    if (recordId(data.versionOf) && data.versionOf !== data.id) restored.versionOf = data.versionOf;
    const source = data.sourceMatch;
    if (recordId(source?.id) && source.id !== data.id) {
      restored.sourceMatch = { id:source.id, page:Number.isInteger(source.page) && source.page>0 && source.page<=80?source.page:null,
        quote:text(source.quote,1600) };
    }
    const decision = data.decision;
    const quote = text(decision?.quote,400);
    const reason = text(decision?.text,300);
    if (quote.trim() && reason.trim() && DropIntelligence.locateQuote(data.body,quote)) {
      restored.decision = { text:reason,quote,createdAt:Number.isFinite(decision.createdAt)?decision.createdAt:0 };
    }
    if (Array.isArray(data.reviewed)) restored.reviewed = data.reviewed.filter(recordId).slice(0,200);
    return restored;
  }

  function saveWatches(updated) {
    try { localStorage.setItem(watchKey,JSON.stringify(updated)); }
    catch { toast('검색 알림을 저장하지 못했어요.','error'); return; }
    watches = updated;
    refreshDataView();
  }

  function currentWatch() {
    return watches.find(watch => queryKey(watch.query) === queryKey(state.query) &&
      watch.kind === state.kind && watch.category === state.category);
  }

  function watchSearch() {
    const query = state.query.trim();
    const words = terms(query);
    if (state.demo || !words.length || results().length || currentWatch()) return;
    if (watches.length >= 40) {
      toast('검색 알림은 40개까지 저장할 수 있어요.','error');
      return;
    }
    saveWatches([{ id:id(), query, terms:words, category:state.category, kind:state.kind, createdAt:Date.now() },...watches]);
  }

  function watchButton(list) {
    if (list.length || state.demo || !terms(state.query).length) return '';
    return currentWatch() ? '<p class="settings-info">새 자료를 기다리는 검색이에요.</p>'
      : '<button class="button" data-action="watch-search">자료가 들어오면 알려줘</button>';
  }

  function watchUpdates(waiting = false) {
    if (state.demo || !watches.length) return '';
    const rows = watches.map(watch => ({
      watch,
      matches:state.records.filter(record => DropIntelligence.matchesWatch(watch,record))
        .sort((a,b) => b.createdAt-a.createdAt),
    })).filter(row => waiting || row.matches.length);
    if (!rows.length) return '';
    const heading = waiting ? '기다리는 검색' : '새 자료가 들어온 검색';
    return '<section class="intake-section"><h2>'+heading+'</h2><ul class="intake-list">'+rows.map(({ watch,matches }) =>
      '<li><div><strong>'+esc(watch.query)+'</strong><small>'+(!matches.length?'새 자료 대기 중':matches.length+'개 일치')+'</small></div>'+
      '<div class="intake-actions">'+matches.slice(0,3).map(record =>
        '<button class="text-link" data-open="'+esc(record.id)+'">'+esc(record.title)+'</button>').join('')+
      '<button class="text-link" data-action="clear-watch" data-id="'+esc(watch.id)+'">알림 해제</button></div></li>').join('')+'</ul></section>';
  }

  function renderWatchUpdates() {
    const target = $('#watch-updates');
    if (target) target.innerHTML = watchUpdates(true);
  }

  function renderIntake() {
    const target = $('#intake-status');
    if (!target) return;
    const enabled = autoEnabled();
    $('#capture-auto-setting').textContent = enabled ? '자동 정리 켜짐' : '자동 정리 설정';
    const records = state.records.filter(record => !record.deletedAt);
    const recent = [...records].sort((a,b) => b.createdAt-a.createdAt).slice(0,5);
    const last = records.find(record => record.id === latestIntakeId) || recent[0];
    $('#capture-summary-status').innerHTML = last ? summaryRecovery(last) : '';
    const pending = records.filter(record => ['queued','held','running'].includes(record.organization?.state)).length;
    const rows = recent.map(record => {
      const version = record.versionOf || DropIntelligence.versionCandidate(record,records);
      const source = record.sourceMatch || DropIntelligence.sourceMatches(record,records).length;
      const label = organizationLabel(record);
      return label || version || source ? '<li><div><strong>'+esc(record.title)+'</strong>'+
        (label ? '<small>'+esc(label)+'</small>' : '')+'</div><div class="intake-actions">'+
        (label ? '<button class="text-link" data-action="open-workflow" data-tab="summary" data-id="'+esc(record.id)+'">요약 보기</button>' : '')+
        (version ? '<button class="text-link" data-action="open-workflow" data-id="'+esc(record.id)+'">변경점 확인</button>' : '')+
        (source ? '<button class="text-link" data-action="open-workflow" data-id="'+esc(record.id)+'">원본 후보 확인</button>' : '')+
        '</div></li>' : '';
    }).join('');
    target.innerHTML = '<section class="intake-section"><div class="section-line"><h2>자동 정리</h2>'+
      (enabled && pending ? '<button class="button" data-action="resume-organization">보류한 정리 다시 시작</button>' : '')+'</div>'+
      '<p class="settings-info">'+(enabled ? '새 자료의 본문을 읽으면 ChatGPT로 요약하고 카테고리를 정리해요.'
        : '원본과 읽은 본문을 저장해요. ChatGPT 자동 정리를 켜면 자료를 넣는 것만으로 요약과 분류까지 이어져요.')+'</p>'+
      (rows ? '<ul class="intake-list">'+rows+'</ul>' : '')+'</section>'+watchUpdates();
  }
  const pathIcons={search:'M21 21l-4.5-4.5 M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0', 'arrow-right':'M5 12h14 M13 6l6 6-6 6', 'arrow-left':'M19 12H5 M11 6l-6 6 6 6', 'arrow-up-right':'M6 18 18 6 M6 6h12v12',close:'M6 6l12 12 M18 6 6 18',plus:'M12 5v14 M5 12h14',minus:'M5 12h14',check:'M5 12l4 4 10-10',file:'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h5',image:'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1 M3 16l5-5 4 4 4-5 5 6 M9 7h.01',link:'M10 13a5 5 0 0 0 7 .2l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7-.2l-3 3a5 5 0 0 0 7 7l2-2',note:'M5 3h14a1 1 0 0 1 1 1v13l-5 4H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1 M14 21v-5h6 M8 8h8 M8 12h7',sheet:'M4 3h16v18H4z M4 9h16 M4 15h16 M10 3v18',presentation:'M3 3h18v13H3z M12 16v5 M8 21h8 M7 7h10 M7 11h6',star:'m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z',download:'M12 3v12 M7 10l5 5 5-5 M5 16v5h14v-5',trash:'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',restore:'M3 10a9 9 0 1 1 1 9 M3 4v6h6 M12 7v5l3 2',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',list:'M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01',chevron:'m9 5 7 7-7 7',folder:'M3 7V4h6l2 3h10v13H3z',settings:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M10 2h4l1 3 3 1 3 3-1 3 1 3-3 3-3 1-1 3h-4l-1-3-3-1-3-3 1-3-1-3 3-3 3-1z',help:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M9.5 9a2.5 2.5 0 1 1 4.4 1.6c-1 .6-1.9 1-1.9 2.4 M12 17h.01',keyboard:'M3 5h18v14H3z M7 9h.01 M11 9h.01 M15 9h.01 M18 9h.01 M7 12h.01 M11 12h.01 M15 12h.01 M18 12h.01 M7 16h10',copy:'M8 8h13v13H8z M16 8V3H3v13h5',sparkles:'m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',shield:'m12 2 8 3v6c0 5-8 11-8 11S4 16 4 11V5z M9 12l2 2 4-4',tag:'m3 3 8 0 10 10-8 8L3 11z M7 7h.01',calendar:'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16',cube:'m12 3 9 5v9l-9 5-9-5V8z M3 8l9 5 9-5 M12 13v9 M7 5l9 5',expand:'M8 3H3v5 M16 3h5v5 M21 16v5h-5 M3 16v5h5',rotate:'M3 10a9 9 0 1 1 1 9 M3 4v6h6',external:'M14 3h7v7 M21 3l-10 10 M10 3H3v18h18v-7',book:'M3 3h6c2 0 3 2 3 2s1-2 3-2h6v17h-6c-2 0-3 2-3 2s-1-2-3-2H3z M12 5v17',upload:'M12 16V3 M7 8l5-5 5 5 M4 16v5h16v-5',info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 11v6 M12 7h.01',edit:'m16 3 5 5-13 13H3v-5z M13 6l5 5',heart:'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8'};
  const icon=(name,cls='')=>'<svg class="icon '+cls+'" viewBox="0 0 24 24" aria-hidden="true"><path d="'+(pathIcons[name]||pathIcons.file)+'"/></svg>';
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const id=()=>crypto.randomUUID?crypto.randomUUID():'rec-'+Date.now()+'-'+Math.random().toString(36).slice(2);
  const unassigned = { id:'uncategorized', name:'미분류', short:'미분류', color:'#adb8d5', symbol:'◌', topics:['원본 자료','메모와 링크'] };
  const categoryColors = ['#8b9be7','#b09bcf','#81b7ae','#d4b18b','#aab484','#d7a5af'];
  const categoryExamples = { brand:'브랜드, 디자인, 패키지', work:'회의, 기획, 계약', learn:'강의, 과제, 연구', life:'여행, 예약, 레시피' };
  let categories = DropData.groups;
  const groupsFor = demo => demo ? DropData.groups : categories;
  const groupOf = record => groupsFor(record.demo ?? state.demo).find(group => group.id === record.category) || unassigned;
  const categoryId = record => groupOf(record).id;
  function visibleGroups() {
    const groups = groupsFor(state.demo);
    return active().some(record => categoryId(record) === unassigned.id) ? [...groups, unassigned] : groups;
  }
  function spaceLegend() {
    return visibleGroups().map(group =>
      '<span><i style="--dot:'+group.color+'"></i>'+esc(group.short)+'</span>').join('');
  }
  const kindName={document:'문서',image:'사진',note:'메모',link:'링크',sheet:'시트',presentation:'발표자료'};
  const kindIcon=k=>({document:'file',image:'image',note:'note',link:'link',sheet:'sheet',presentation:'presentation'}[k]||'file');
  function all(){return state.demo?DropData.samples:state.records;}
  function active(){return all().filter(d=>!d.deletedAt);}
  function mappedRecords() {
    return active().map(record => categoryId(record) === record.category ? record : { ...record, category:unassigned.id, topic:'' });
  }

  let searchHistory = [];
  let pendingSearch = false;
  const historyKey = 'dmi.searchHistory';
  const queryKey = query => query.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
  function loadSearchHistory() {
    try {
      const stored = JSON.parse(localStorage.getItem(historyKey) || '[]');
      return stored.filter(entry => typeof entry?.query === 'string' && entry.query.trim() &&
        Number.isSafeInteger(entry.count) && entry.count > 0 && Number.isFinite(entry.usedAt)).slice(0,80);
    } catch { return []; }
  }

  function renderFrequentSearches() {
    const host = $('#frequent-searches');
    if (!host) return;
    const searches = state.demo ? [] : searchHistory.slice(0,5);
    host.hidden = !searches.length;
    host.innerHTML = searches.length ? '<span>자주 찾는 검색어</span>'+searches.map(({ query }) =>
      '<button type="button" class="suggestion" data-action="frequent-search" data-query="'+esc(query)+'">'+esc(query)+'</button>').join('') : '';
  }

  function rememberSearch(query) {
    const entered = query.trim().slice(0,300);
    if (!entered || state.demo) return;
    const key = queryKey(entered);
    const previous = searchHistory.find(entry => queryKey(entry.query) === key);
    searchHistory = [{ query:entered, count:(previous?.count || 0)+1, usedAt:Date.now() },
      ...searchHistory.filter(entry => entry !== previous)]
      .sort((a,b) => b.count-a.count || b.usedAt-a.usedAt).slice(0,80);
    try { localStorage.setItem(historyKey, JSON.stringify(searchHistory)); } catch {}
  }

  function finishSearch() {
    if (!pendingSearch) return;
    pendingSearch = false;
    rememberSearch(state.query);
  }
  function recordById(value){return all().find(d=>d.id===value)||state.records.find(d=>d.id===value)||DropData.samples.find(d=>d.id===value);}
  function fileIcon(d){return '<span class="file-icon '+esc(d.kind)+'">'+icon(kindIcon(d.kind))+'</span>';}
  function paintIcons(root=document){$$('[data-icon]',root).forEach(el=>el.innerHTML=icon(el.dataset.icon));}
  function dateLabel(value,long=false){const d=new Date(value),now=new Date(),days=Math.floor((Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())-Date.UTC(d.getFullYear(),d.getMonth(),d.getDate()))/86400000);if(!long){if(days===0)return'오늘';if(days===1)return'어제';if(days<7)return days+'일 전';}return new Intl.DateTimeFormat('ko-KR',{year:long?'numeric':undefined,month:'numeric',day:'numeric',timeZone:'Asia/Seoul'}).format(d).replace(/\.$/,'');}
  const formatSize=v=>v<1024?v+' B':v<1048576?(v/1024).toFixed(0)+' KB':(v/1048576).toFixed(1)+' MB';
  function terms(query) {
    return DropSearch.prepare(query).words.map(word => word.root || word.word);
  }
  function highlight(text,query=state.query,ocr=false) {
    const pattern = DropSearch.prepare(query,ocr).highlight;
    if (!pattern) return esc(text);
    return String(text).split(pattern).map((part,index) => index%2 ? '<mark>'+esc(part)+'</mark>' : esc(part)).join('');
  }
  function matchRecords(records,query) {
    const plan = DropSearch.prepare(query);
    return records.map(record => ({record,match:plan.words.length ? DropSearch.find(record,plan,groupOf(record).name) : null}))
      .filter(result => !plan.words.length || result.match);
  }
  const semantic = DropSemantic.create({store:DropStore});
  let semanticRun;
  let answerSession;

  const canAnswer = record => Boolean(record && !record.demo && !record.deletedAt &&
    record.status !== 'reading' && record.body?.trim());

  async function showDocumentAnswer(records) {
    if (records) {
      if (records.length>8) return toast('한 번에 자료 8개까지 질문할 수 있어요.','error');
      const readable = records.filter(canAnswer);
      if (!readable.length) return toast('읽을 수 있는 본문이 있는 자료를 선택해주세요.','error');
      const ids = readable.map(record => record.id);
      if (!answerSession || ids.join(',') !== answerSession.ids.join(',')) {
        answerSession = {ids,turns:[],draft:'',preview:null,busy:'',error:''};
      }
      answerSession.skipped = records.length-readable.length;
    }
    const session = answerSession;
    if (!session) return;
    if (state.modal!=='detail' || !session.ids.includes(state.detail)) await openRecord(session.ids[0]);
    const panel = $('#detail-answer-panel',overlay);
    if (!panel || state.modal!=='detail' || session!==answerSession || !session.ids.includes(state.detail)) return;
    const picker = session.ids.length>1 ? '<div class="answer-source-picker"><label for="answer-source">볼 자료</label>'+
      '<select class="text-input" id="answer-source">'+session.ids.map(id => '<option value="'+esc(id)+'">'+
        esc(recordById(id)?.title || '보관함에서 찾을 수 없는 자료')+'</option>').join('')+'</select></div>' : '';
    panel.innerHTML = '<div class="answer-panel-header"><h2 id="detail-answer-title">자료에 질문하기</h2>'+
      '<button type="button" class="icon-button" data-action="close-answer-panel" aria-label="질문창 닫기">'+icon('close')+'</button></div>'+
      picker+'<div class="document-answer">'+
      (session.skipped?'<p class="settings-info">읽은 본문이 없는 자료 '+session.skipped+'개를 제외했어요.</p>':'')+
      '<div id="answer-turns"></div><form id="answer-form">'+
      '<label class="field-label" for="answer-question">질문</label><textarea class="text-input" id="answer-question" maxlength="600" rows="3" required'+
      ' placeholder="이 자료에 나온 일정을 알려줘"></textarea>'+
      '<div class="answer-actions"><button type="submit" class="button primary">보낼 내용 확인</button></div></form>'+
      '<div id="answer-preview"></div><p id="answer-status" role="status"></p><div id="answer-settings"></div></div>';
    const source = $('#answer-source',panel);
    if (source) {
      source.value = state.detail;
      source.onchange = async () => {
        const requested = source.value;
        try {
          if (await openRecord(requested,{answer:session})) return;
        } catch {}
        if (source.isConnected && source.value===requested) {
          source.value = state.detail;
          toast('자료를 열지 못했어요.','error');
        }
      };
    }
    const form = $('#answer-form',panel);
    const question = $('#answer-question',form);
    question.value = session.draft;
    question.addEventListener('input',() => {
      session.draft = question.value;
      if (session.preview) {session.preview=null;renderDocumentAnswer(session);}
    });
    form.onsubmit = event => {event.preventDefault();prepareAnswer(session);};
    setDetailPanel('answer');
    renderDocumentAnswer(session);
    revealDetailReader();
    question.scrollIntoView({block:'nearest',inline:'nearest'});
    question.focus({preventScroll:true});
  }

  function renderDocumentAnswer(session) {
    if (session!==answerSession || state.modal!=='detail') return;
    const panel = $('#detail-answer-panel:not([hidden])',overlay);
    if (!panel) return;
    const turns = $('#answer-turns',panel);
    const preview = $('#answer-preview',panel);
    const form = $('#answer-form',panel);
    $('textarea',form).disabled = Boolean(session.busy);
    $('button',form).disabled = Boolean(session.busy);
    turns.innerHTML = session.turns.map((turn,i) => '<article class="answer-turn"><p class="answer-question">'+esc(turn.question)+'</p>'+
      '<div class="answer-response">'+esc(turn.answer)+'</div>'+(turn.citations.length?'<div class="answer-citations"><h3>원문 근거</h3><ol>'+
        turn.citations.map((citation,j) => '<li><button class="text-link" data-action="answer-proof" data-turn="'+i+'" data-citation="'+j+'">'+
          '<strong>'+esc(citation.title)+(citation.page?' · '+citation.page+'쪽':'')+'</strong><span>'+esc(citation.quote)+'</span></button></li>').join('')+
        '</ol></div>':'')+(!turn.insufficient?'<button class="button" data-action="save-answer" data-turn="'+i+'"'+
          (turn.saved || turn.saving?' disabled':'')+'>'+(turn.saved?'메모로 저장됨':'새 메모로 저장')+'</button>':'')+'</article>').join('');
    const pending = session.preview;
    preview.innerHTML = pending ? '<section class="answer-review"><h3>ChatGPT에 보낼 내용</h3><p>'+esc(pending.question)+'</p>'+
      '<details open><summary>원문 발췌 '+pending.sources.length+'개</summary><ol>'+pending.sources.map(source => '<li><strong>'+esc(source.title)+
        (source.page?' · '+source.page+'쪽':'')+'</strong><blockquote>'+esc(source.text)+'</blockquote></li>').join('')+'</ol></details>'+
      (pending.previous?'<details><summary>직전 질문과 답변</summary><p>'+esc(pending.previous.question)+'</p><blockquote>'+esc(pending.previous.answer)+'</blockquote></details>':'')+
      '<div class="answer-actions"><button type="button" class="button primary" data-action="send-answer"'+
      (session.busy?' disabled':'')+'>ChatGPT에 보내기</button></div></section>' : '';
    const status = $('#answer-status',panel);
    status.textContent = session.busy || session.error;
    $('#answer-settings',panel).innerHTML = session.needsSettings ? '<button class="button" data-action="settings">AI 연결 설정</button>' : '';
  }

  async function prepareAnswer(session) {
    const question = session.draft.trim();
    if (!question || session.busy) return;
    session.preview = null;
    session.error = '';
    session.needsSettings = false;
    session.busy = '자료에서 관련 발췌를 찾고 있어요…';
    renderDocumentAnswer(session);
    try {
      const records = await Promise.all(session.ids.map(id => DropStore.get(id)));
      if (!records.every(canAnswer)) throw new Error('선택한 자료가 바뀌었어요. 자료를 다시 선택해주세요.');
      const last = session.turns.at(-1);
      const previous = last ? {question:last.question,answer:last.answer.slice(0,1400)} : undefined;
      const query = DropSearch.prepare((previous ? previous.question+' '+question : question).slice(0,300));
      const sources = await semantic.answerPassages(records,(question+(previous?' '+previous.question:'')).slice(0,300),
        new AbortController().signal,text => DropSearch.find({body:text},query)?.score || 0);
      while (sources.length && JSON.stringify({question,previous,sources}).length>11500) sources.pop();
      if (!sources.length) throw new Error('보낼 수 있는 원문 발췌를 찾지 못했어요.');
      session.preview = {question,previous,sources};
    } catch (error) {session.error=error.message || '발췌를 준비하지 못했어요.';}
    finally {
      session.busy='';
      renderDocumentAnswer(session);
      if (session===answerSession && session.preview && state.modal==='detail') {
        $('#detail-answer-panel:not([hidden]) #answer-preview',overlay)?.scrollIntoView({block:'nearest',inline:'nearest'});
      }
    }
  }

  async function sendAnswer(session) {
    const pending = session?.preview;
    if (!pending || session.busy || session.draft.trim()!==pending.question) return;
    session.busy = 'ChatGPT가 답변을 작성하고 있어요…';
    session.error = '';
    session.needsSettings = false;
    renderDocumentAnswer(session);
    try {
      const latest = new Map(await Promise.all(session.ids.map(async id => [id,await DropStore.get(id)])));
      if (!pending.sources.every(source => canAnswer(latest.get(source.id)) && latest.get(source.id).body.includes(source.text))) {
        session.preview = null;
        session.error = '원문이 바뀌었어요. 보낼 내용을 다시 확인해주세요.';
        return;
      }
      const {question,previous,sources} = pending;
      const reply = await DropPlanUI.answer({consent:true,question,previous,sources:sources.map(({title,text}) => ({title,text}))});
      const citations = reply.citations.map(({source,quote}) => {
        const excerpt = sources[source-1];
        if (!excerpt?.text.includes(quote)) throw new Error('invalid_answer');
        return {id:excerpt.id,title:excerpt.title,page:excerpt.page,quote};
      });
      session.turns.push({question,answer:reply.answer,insufficient:reply.insufficient,citations});
      session.draft = '';
      session.preview = null;
      const input = $('#answer-question',overlay);
      if (session===answerSession && state.modal==='detail' && input) input.value = '';
    } catch (error) {
      session.error = error.message === 'incomplete' ? 'ChatGPT 답변이 중간에 끊겼어요. 같은 질문으로 다시 요청할 수 있어요.' :
        DropPlanUI.message(error.message);
      session.needsSettings = ['disconnected','permission_required','reauth_required','unverified','limited','forbidden','model_unavailable'].includes(error.message);
    } finally {session.busy='';renderDocumentAnswer(session);}
  }

  async function saveAnswerNote(index) {
    const session = answerSession;
    const turn = session?.turns[index];
    if (!turn || turn.saved || turn.saving || turn.insufficient) return;
    turn.saving = true;
    renderDocumentAnswer(session);
    try {
      const evidence = turn.citations.map(item => '- '+item.title+(item.page?' '+item.page+'쪽':'')+' · '+item.quote).join('\n');
      const note = await saveText('## 질문\n\n'+turn.question+'\n\n## AI 답변\n\n'+turn.answer+
        '\n\n## 원문 근거\n\n'+evidence,'AI 답변 · '+turn.question.slice(0,90),{organize:false});
      turn.saved = Boolean(note);
    } finally {turn.saving=false;renderDocumentAnswer(session);}
  }

  async function openAnswerProof(turnIndex,citationIndex) {
    const session = answerSession;
    const layer = state.layer;
    const citation = session?.turns[turnIndex]?.citations[citationIndex];
    if (!citation) return;
    const record = await DropStore.get(citation.id);
    if (state.layer!==layer || state.modal!=='detail' || session!==answerSession) return;
    if (!canAnswer(record) || !record.body.includes(citation.quote)) return toast('원문에서 같은 구절을 확인할 수 없어요.','error');
    const opened = await openRecord(citation.id,{page:citation.page,quote:citation.quote,answer:session});
    if (opened && !citation.page) $('.detail-body mark.is-current',overlay)?.scrollIntoView({block:'center'});
  }

  function stopSemanticSearch() {
    semanticRun?.controller.abort();
    semanticRun = null;
    renderSemanticStatus();
  }
  function renderSemanticStatus() {
    const target = $('#semantic-search-status');
    if (target) target.textContent = semanticRun?.query === state.query.trim() ? semanticRun.message : '검색을 누르면 뜻이 비슷한 자료도 찾아요.';
  }
  async function runSemanticSearch() {
    stopSemanticSearch();
    const query = state.query.trim();
    if (!query || state.demo) return;
    const records = active().filter(record => !record.demo && record.status !== 'reading');
    if (!records.length) return;
    const controller = new AbortController();
    const run = {query,controller,message:'의미 검색을 준비하고 있어요…'};
    semanticRun = run;
    renderResults();
    try {
      const hits = await semantic.search(records,query,controller.signal,(done,total) => {
        if (semanticRun !== run) return;
        run.message = '의미 검색 준비 중 · 자료 '+done+' / '+total;
        renderSemanticStatus();
      });
      if (semanticRun !== run) return;
      run.hits = hits;
      run.message = '키워드와 의미 검색을 적용했어요.';
    } catch {
      if (semanticRun !== run) return;
      run.message = '의미 검색을 사용할 수 없어 키워드 결과를 표시해요. 검색을 눌러 다시 시도할 수 있어요.';
    }
    renderResults();
  }
  function results() {
    let list = all().filter(d => Boolean(d.deletedAt) === (state.scope === 'trash'));
    if (state.scope === 'starred') list = list.filter(d => d.starred);
    if (state.scope === 'recent') list = list.filter(d => d.readAt);
    if (state.category !== 'all') list = list.filter(d => categoryId(d) === state.category);
    if (state.kind !== 'all') list = list.filter(d => state.kind === 'document' ? ['document','presentation'].includes(d.kind) : d.kind === state.kind);
    let rows = matchRecords(list,state.query).sort((a,b) => {
      if (a.match && b.match && a.match.score !== b.match.score) return b.match.score-a.match.score;
      if (state.scope === 'recent') return (b.record.readAt||0)-(a.record.readAt||0);
      return b.record.createdAt-a.record.createdAt;
    });
    if (state.view === 'find' && semanticRun?.query === state.query.trim() && semanticRun.hits) {
      rows = DropSemantic.merge(rows,semanticRun.hits,list);
    }
    if (state.sort === 'oldest') rows.sort((a,b) => a.record.createdAt-b.record.createdAt);
    if (state.sort === 'title') rows.sort((a,b) => a.record.title.localeCompare(b.record.title,'ko'));
    return rows;
  }
  function resultSnippet(record,match) {
    if (match) return '<span class="search-match-source">'+esc(match.field)+'</span> '+
      highlight(match.snippet,state.query,Boolean(record.ocr && ['본문','자료 설명'].includes(match.field)));
    return esc(record.organization?.summary || record.description || record.body.slice(0,100) || '원본을 안전하게 보관하고 있어요.');
  }
  function cover(d){
    if(d.kind==='image'&&!d.demo)return'<div class="card-cover image-cover"><img data-thumb="'+esc(d.id)+'" alt="'+esc(d.title)+'" loading="lazy"></div>';
    const label='<span class="cover-label">'+esc(d.demo?'PERSONAL ARCHIVE':(d.filename?.split('.').pop()||'MEMORY').toUpperCase())+'</span>';
    if(d.cover==='brand')return'<div class="card-cover cover-brand">'+label+'<div class="brand-package">own.<small>LESS, BUT BETTER</small></div></div>';
    if(d.cover==='colors')return'<div class="card-cover cover-colors">'+label+'<div class="color-swatches">'+['#A8B493','#E9E3D2','#B6493B','#C4B79A'].map((s,i)=>'<div class="color-swatch"><i style="--swatch:'+s+'"></i><span>COLOR '+(i+1)+'</span></div>').join('')+'</div></div>';
    if(d.kind==='note')return'<div class="card-cover cover-note">'+label+'<p class="mini-note">'+esc((d.description||d.body.replace(/#+\s*/g,'')).slice(0,55))+'</p></div>';
    if(d.kind==='link')return'<div class="card-cover cover-link">'+label+'<div class="mini-browser"><div class="browser-dots">•••</div><div class="browser-content"><small>READ & REMEMBER</small><strong>'+esc(d.title.slice(0,32))+'</strong><i></i><i></i></div></div></div>';
    if(d.kind==='sheet')return'<div class="card-cover cover-sheet">'+label+'<div class="mini-sheet"><div class="sheet-name">'+esc(d.title.slice(0,22))+'</div><div class="sheet-lines">'+['항목','진행','메모','리서치','완료','확인','기획','진행 중','검토','준비','예정','—'].map(s=>'<span>'+s+'</span>').join('')+'</div></div></div>';
    if(d.kind==='presentation')return'<div class="card-cover cover-slide">'+label+'<div class="mini-slide"><small>THOUGHTS & IDEAS</small><strong>'+esc(d.title.slice(0,22))+'</strong><i></i></div></div>';
    if(d.cover==='photo')return'<div class="card-cover cover-photo" style="padding:0"><div class="abstract-scene"></div></div>';
    return'<div class="card-cover">'+label+'<div class="mini-document"><div class="mini-title">'+esc(d.title.slice(0,30))+'</div><div class="mini-rule"></div><div class="mini-lines">'+Array.from({length:13},()=>'<i></i>').join('')+'</div></div></div>';
  }
  let recordSelection = null;
  let selectableIds = [];

  function allResultsSelected() {
    return Boolean(recordSelection && selectableIds.length &&
      selectableIds.every(id => recordSelection.ids.has(id)));
  }

  function selectedRecords() {
    if (!recordSelection) return [];
    const byId = new Map(state.records.map(record => [record.id, record]));
    return [...recordSelection.ids].map(id => byId.get(id)).filter(record => record && !record.demo &&
      Boolean(record.deletedAt) === recordSelection.trash);
  }

  function selectionToolbar(records) {
    selectableIds = state.demo ? [] : records.map(record => record.id);
    if (state.demo) {
      recordSelection = null;
      return '';
    }
    const trash = state.scope === 'trash';
    if (recordSelection && recordSelection.trash !== trash) recordSelection = null;
    if (!recordSelection && !records.length) return '';
    const count = selectedRecords().length;
    const action = (name,label,style='') => '<button type="button" class="button batch-operation '+style+
      '" data-action="'+name+'"'+(!count?' disabled':'')+'>'+label+'</button>';
    const actions = recordSelection
      ? '<span id="batch-count" role="status">'+count+'개 선택</span>'+
        (trash ? action('batch-restore','복원','primary')+action('batch-permanent-delete','영구 삭제','permanent-delete')
          : action('batch-edit','일괄 편집','primary')+action('batch-trash','휴지통으로 이동','permanent-delete'))+
        '<button type="button" class="button" data-action="batch-toggle">선택 취소</button>'
      : '<button type="button" class="button" data-action="batch-toggle">'+icon('check')+'여러 자료 선택</button>';
    const selectAll = '<button type="button" class="button batch-select-all" data-action="batch-select-all"'+
      (!selectableIds.length?' disabled':'')+' title="현재 검색·필터에 맞는 자료">'+
      (allResultsSelected()?'전체 선택 해제':'전체 선택')+'</button>';
    return '<div class="batch-toolbar" role="group" aria-label="여러 자료 선택">'+
      '<div class="batch-toolbar-actions">'+actions+'</div>'+selectAll+'</div>';
  }

  function toggleAllResults() {
    if (state.demo || !selectableIds.length) return;
    const trash = state.scope === 'trash';
    if (!recordSelection || recordSelection.trash !== trash) recordSelection = { ids:new Set(),trash };
    const deselect = allResultsSelected();
    for (const id of selectableIds) {
      if (deselect) recordSelection.ids.delete(id);
      else recordSelection.ids.add(id);
    }
    refreshDataView();
    $('.batch-select-all')?.focus({preventScroll:true});
  }

  function recordAttributes(record, className, match) {
    if (!recordSelection) {
      const page = Number.isInteger(match?.page) && match.page > 0 ? ' data-page="'+match.page+'"' : '';
      return 'class="'+className+'" data-open="'+esc(record.id)+'"'+page+' tabindex="0" role="button" aria-label="'+esc(record.title)+' 열기"';
    }
    return 'class="'+className+' batch-option'+(recordSelection.ids.has(record.id)?' batch-selected':'')+'"';
  }

  function recordControls(record) {
    if (!recordSelection) return pinButton(record);
    return '<label class="batch-check"><input type="checkbox" data-selection-id="'+esc(record.id)+'" aria-label="'+
      esc(record.title)+' 선택"'+(recordSelection.ids.has(record.id)?' checked':'')+'></label>';
  }

  function updateRecordSelection(input) {
    if (!recordSelection) return;
    const id = input.dataset.selectionId;
    if (input.checked) recordSelection.ids.add(id);
    else recordSelection.ids.delete(id);
    input.closest('.batch-option')?.classList.toggle('batch-selected',input.checked);
    const count = selectedRecords().length;
    $('#batch-count').textContent = count+'개 선택';
    $$('.batch-operation').forEach(button => { button.disabled = !count; });
    $('.batch-select-all').textContent = allResultsSelected()?'전체 선택 해제':'전체 선택';
  }

  function applyBatchRecords(records, selection) {
    const byId = new Map(records.map(record => [record.id,record]));
    state.records = state.records.map(record => byId.get(record.id) || record);
    if (selection && recordSelection === selection) recordSelection = null;
    refreshDataView();
  }

  function showBatchForm({ title, action, fields, submit, destructive = false, trash = false }) {
    const records = selectedRecords();
    if (!records.length || state.demo || (state.scope === 'trash') !== trash) return;
    const selection = recordSelection;
    openLayer(modalHeader(title)+'<form id="batch-record-form">'+
      '<div class="modal-body">'+fields+
      '<details'+(trash?' open':'')+'><summary>선택한 자료 '+records.length+'개</summary><ul class="batch-sources">'+
      records.map(record => '<li>'+esc(record.title)+'</li>').join('')+'</ul></details>'+
      '<p role="alert"></p></div><div class="modal-footer">'+
      '<button type="button" class="button" data-action="close-overlay">취소</button>'+
      '<button type="submit" class="button '+(destructive?'permanent-delete':'primary')+'">'+action+'</button></div></form>',
    'batch-records',false,title);
    const form = $('#batch-record-form');
    const button = $('button[type="submit"]',form);
    form.onsubmit = async event => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      const feedback = $('[role="alert"]',form);
      feedback.textContent = '';
      try {
        const result = await submit(records.map(record => record.id),new FormData(form));
        if (form.isConnected) closeLayer(true);
        applyBatchRecords(result.records,selection);
        $('[data-action="batch-toggle"]')?.focus();
        toast(result.message,'success',result.undo);
      } catch (error) {
        feedback.textContent = error.message || '선택 자료를 저장하지 못했어요.';
      } finally { button.disabled = false; }
    };
  }

  function showBatchEdit() {
    const distinctTags = new Map();
    for (const record of selectedRecords()) {
      for (const tag of record.tags) {
        const key = DropStore.tagKey(tag);
        if (tag.trim() && !distinctTags.has(key)) distinctTags.set(key,tag);
      }
    }
    const tagOptions = [...distinctTags.values()].sort((a,b) => a.localeCompare(b,'ko'));
    const tagChoices = tagOptions.map((tag,index) => '<label class="batch-tag-choice">'+
      '<input type="checkbox" name="remove" value="'+index+'"><span>'+esc(tag)+'</span></label>').join('');
    showBatchForm({ title:'선택 자료 편집',action:'변경 적용',
      fields:'<div class="batch-fields"><label for="batch-category-select">카테고리 변경</label>'+
        '<select class="text-input" id="batch-category-select" name="category"><option value="">유지</option>'+
        categoryOptions()+'</select><label for="batch-pin">고정 상태</label>'+
        '<select id="batch-pin" class="text-input" name="pin"><option value="">유지</option>'+
        '<option value="pin">고정</option><option value="unpin">고정 해제</option></select>'+
        '<label for="batch-add-tags">추가할 태그</label><input id="batch-add-tags" class="text-input" name="add" maxlength="1300" placeholder="태그를 쉼표로 구분">'+
        '<fieldset class="batch-remove-tags"><legend>제거할 태그</legend>'+
        (tagChoices ? '<div class="batch-tag-options">'+tagChoices+'</div>' : '<p>선택한 자료에 태그가 없어요.</p>')+
        '</fieldset></div>',
      submit:async (ids,form) => {
        const pin = form.get('pin');
        const result = await DropStore.editSelected(ids,{
          category:form.get('category'), starred:pin ? pin === 'pin' : undefined,
          addTags:form.get('add'), removeTags:form.getAll('remove').map(index => tagOptions[Number(index)]),
        });
        if (result.categories) categories = result.categories;
        return { records:result.records,message:'자료 '+result.records.length+'개를 수정했어요.' };
      },
    });
  }

  function showBatchTrash() {
    showBatchForm({ title:'선택 자료를 휴지통으로 이동',action:'휴지통으로 이동',destructive:true,
      fields:'<p>선택한 자료는 휴지통에서 다시 복원할 수 있어요.</p>',
      submit:async ids => {
        const records = await DropStore.trashSelected(ids);
        return { records,message:'자료 '+records.length+'개를 휴지통으로 옮겼어요.',
          undo:async () => {
            try {
              const restored = await DropStore.restoreSelected(ids,records[0].deletedAt);
              applyBatchRecords(restored);
              toast(restored.length ? '자료 '+restored.length+'개를 되돌렸어요.' : '되돌릴 자료가 남아 있지 않아요.');
            } catch { toast('자료를 되돌리지 못했어요. 휴지통에서 다시 시도해주세요.','error'); }
          },
        };
      },
    });
  }

  async function restoreBatch(button) {
    if (button.disabled || state.scope !== 'trash') return;
    const selection = recordSelection;
    const ids = selectedRecords().map(record => record.id);
    if (!ids.length) return;
    button.disabled = true;
    try {
      const records = await DropStore.restoreSelected(ids);
      applyBatchRecords(records,selection);
      $('[data-action="batch-toggle"]')?.focus();
      toast('자료 '+records.length+'개를 복원했어요.');
    } catch (error) {
      toast(error.message || '자료를 복원하지 못했어요.','error');
    } finally { button.disabled = false; }
  }

  function forgetRecords(ids) {
    const removed = new Set(ids);
    state.records = state.records.filter(record => !removed.has(record.id));
    for (const id of removed) {
      forgetAssetURL(id);
      forgetAssetURL('preview:'+id);
    }
  }

  function forgetAssetURL(key) {
    if (urls.has(key)) URL.revokeObjectURL(urls.get(key));
    urls.delete(key);
  }

  function showBatchPermanentDelete() {
    const targets = selectedRecords().map(({ id,deletedAt }) => ({ id,deletedAt }));
    showBatchForm({
      title:'선택 자료 영구 삭제',action:'영구 삭제',destructive:true,trash:true,
      fields:'<p>Drop에 보관된 기록과 원본을 삭제합니다. 삭제한 자료는 복원할 수 없어요.</p>',
      submit:async () => {
        let removed;
        try { removed = await DropStore.removeSelectedTrashed(targets); }
        catch (error) {
          state.records = await DropStore.all().catch(() => state.records);
          refreshDataView();
          throw error;
        }
        forgetRecords(removed);
        return { records:[],message:'자료 '+removed.length+'개의 기록과 원본을 영구 삭제했어요.' };
      },
    });
  }
  function pinButton(d){return'<button class="card-pin '+(d.starred?'is-pinned':'')+'" data-action="pin" data-id="'+esc(d.id)+'" aria-label="'+(d.starred?'고정 해제':'기록 고정')+'" aria-pressed="'+!!d.starred+'">'+icon('star')+'</button>';}
  function card({record:d,match}){return'<article '+recordAttributes(d,'record-card',match)+'>'+cover(d)+recordControls(d)+'<div class="card-body"><div class="card-type">'+icon(kindIcon(d.kind))+esc(d.sourceLabel||kindName[d.kind])+(d.status==='stored'?' · 원본 보관':'')+'</div><h3>'+highlight(d.title)+'</h3><p class="card-description">'+resultSnippet(d,match)+'</p><div class="card-foot"><span class="category-tag">'+esc(groupOf(d).name)+'</span><time class="card-date">'+dateLabel(d.createdAt)+'</time></div></div></article>';}
  function listRow({record:d,match}){return'<div '+recordAttributes(d,'list-record',match)+'>'+fileIcon(d)+'<div class="list-main"><strong>'+highlight(d.title)+'</strong><p>'+resultSnippet(d,match)+'</p></div><span class="category-tag">'+esc(groupOf(d).name)+'</span><span class="list-type">'+esc(kindName[d.kind])+'</span><time class="list-date">'+dateLabel(d.createdAt)+'</time>'+recordControls(d)+'</div>';}
  function empty(kind='records'){const data=kind==='search'?['search','아직 떠오르는 기록이 없어요.','다른 단어나 조금 더 짧은 표현으로 찾아보세요.']:kind==='trash'?['trash','휴지통이 비어 있어요.','삭제한 기록은 여기에서 다시 꺼낼 수 있어요.']:['folder','기억이 쌓이면, 여기에.','파일을 넣거나 짧은 생각을 남겨보세요.<br>찾고 싶은 순간에 다시 만날 수 있도록.'];return'<div class="empty-state"><div class="empty-symbol">'+icon(data[0])+'</div><h2>'+data[1]+'</h2><p>'+data[2]+'</p>'+(kind==='records'?'<button class="button primary" data-action="navigate" data-view="add">첫 기록 넣기 '+icon('plus')+'</button><button class="button ghost" data-action="samples">샘플 둘러보기</button>':kind==='search'?'<button class="button" data-action="clear-filters">검색 조건 초기화</button>':'')+'</div>';}
  function demoBar(){return state.demo?'<div class="demo-bar">'+icon('info')+'<span>26개의 샘플로 둘러보는 공간이에요.</span><button data-action="leave-samples">내 기록으로 돌아가기</button></div>':'';}
  function typeFilters(){return'<div class="type-filters">'+[['all','전체'],['document','문서'],['image','사진'],['link','링크'],['note','메모'],['sheet','시트']].map(([k,n])=>'<button class="filter-chip '+(state.kind===k?'active':'')+'" data-action="kind" data-kind="'+k+'" aria-pressed="'+(state.kind===k)+'">'+n+'</button>').join('')+'</div>';}
  function tools(){return'<div class="results-tools"><select id="sort-select" class="sort-select" aria-label="기록 정렬"><option value="newest" '+(state.sort==='newest'?'selected':'')+'>'+(state.query.trim()?'검색 관련도순':'최근 저장순')+'</option><option value="oldest" '+(state.sort==='oldest'?'selected':'')+'>오래된 순</option><option value="title" '+(state.sort==='title'?'selected':'')+'>이름순</option></select><div class="view-options" role="group" aria-label="기록 보기 방식"><button class="icon-button '+(state.layout==='grid'?'active':'')+'" data-action="layout" data-layout="grid" aria-label="카드로 보기" aria-pressed="'+(state.layout==='grid')+'">'+icon('grid')+'</button><button class="icon-button '+(state.layout==='list'?'active':'')+'" data-action="layout" data-layout="list" aria-label="목록으로 보기" aria-pressed="'+(state.layout==='list')+'">'+icon('list')+'</button></div></div>';}
  function collectionCards() {
    const counts = new Map();
    for (const record of active()) {
      const key = categoryId(record);
      counts.set(key,(counts.get(key) || 0)+1);
    }
    const groups = visibleGroups();
    const manage = state.demo ? '' : '<button class="button" data-action="manage-categories">'+icon('settings')+'카테고리 관리</button>';
    return '<div class="category-heading"><h2>카테고리</h2>'+manage+'</div>'+
      (groups.length ? '<div class="collection-row">'+groups.map(group => {
        const selected = state.category === group.id;
        return '<button class="collection-card '+(selected?'active':'')+'" data-action="category" data-category="'+
          esc(group.id)+'" aria-pressed="'+selected+'"><span class="collection-symbol" aria-hidden="true">'+esc(group.symbol)+
          '</span><span class="collection-bottom">'+esc(group.name)+'<small>'+(counts.get(group.id) || 0)+'</small></span></button>';
      }).join('')+'</div>' : '');
  }
  function renderFind() {
    return '<section class="content-page page-shell">'+demoBar()+
      '<div class="content-intro"><h1>내 자료 <span>검색</span></h1><p>파일명, 본문, 태그, 요약, 내 메모를 검색해 원본을 찾을 수 있어요.</p></div>'+
      '<form id="find-form" class="search-box" role="search">'+icon('search')+
      '<input id="find-input" type="search" maxlength="300" placeholder="예: 지난번 저장한 브랜드 사례" value="'+
      esc(state.query)+'" aria-label="전체 기록 검색" autocomplete="off">'+
      '<button type="button" class="clear-search" data-action="clear-query" aria-label="검색어 지우기" '+(!state.query?'hidden':'')+'>'+
      icon('close')+'</button><button type="submit" class="button primary find-submit">검색</button></form>'+
      (!state.demo?'<p id="semantic-search-status" class="settings-info" role="status"></p>':'')+
      '<div id="frequent-searches" class="suggestions" hidden></div>'+
      '<div id="watch-updates">'+watchUpdates(true)+'</div><div id="find-categories">'+collectionCards()+'</div><div id="find-results"></div></section>';
  }
  function renderResults(){const list=results(),target=$('#find-results');if(!target)return;renderSemanticStatus();target.innerHTML='<div class="results-top">'+typeFilters()+tools()+'</div>'+selectionToolbar(list.map(({record})=>record))+'<div class="results-meta"><span>'+(state.query?'검색 결과':'최근의 기억')+' <strong>'+list.length+'</strong>'+(state.category!=='all'?' · '+esc(groupOf({category:state.category}).name):'')+'</span>'+(state.query?'<button class="text-link" data-action="save-collection">이 검색 모아두기 '+icon('plus')+'</button>':'<span>'+ (state.demo?'샘플 기록':'나만의 기록')+'</span>')+'</div>'+(list.length?'<div class="'+(state.layout==='grid'?'record-grid':'record-list')+'">'+list.slice(0,state.limit).map(state.layout==='grid'?card:listRow).join('')+'</div>'+(list.length>state.limit?'<div class="load-more"><button class="button" data-action="load-more">기록 더 보기 '+icon('plus')+'</button></div>':''):empty(state.query||state.kind!=='all'||state.category!=='all'?'search':'records')+watchButton(list));loadThumbnails();}
  function renderSidebar(){const count=active().length;return'<aside class="library-sidebar" aria-label="기록 범위"><div class="sidebar-label">MY MEMORY</div>'+[['all','folder','모든 기록',count],['starred','star','고정한 기록',active().filter(d=>d.starred).length],['recent','clock','최근 열어본',active().filter(d=>d.readAt).length],['trash','trash','휴지통',all().filter(d=>d.deletedAt).length]].map(([k,i,n,c])=>'<button class="sidebar-item '+(state.scope===k&&state.category==='all'?'active':'')+'" data-action="scope" data-scope="'+k+'">'+icon(i)+n+'<small>'+c+'</small></button>').join('')+'<div class="sidebar-label">카테고리'+(state.demo?'':' <button class="text-link" data-action="manage-categories">관리</button>')+'</div>'+visibleGroups().map(g=>'<button class="sidebar-item '+(state.category===g.id?'active':'')+'" data-action="category" data-category="'+esc(g.id)+'"><i class="sidebar-dot" style="--dot:'+g.color+'"></i>'+esc(g.name)+'<small>'+active().filter(d=>categoryId(d)===g.id).length+'</small></button>').join('')+(state.collections.length?'<div class="sidebar-label">내가 모아둔 검색</div>'+state.collections.map(c=>'<button class="sidebar-item" data-action="collection" data-id="'+esc(c.id)+'">'+icon('search')+esc(c.name)+'</button>').join(''):'')+'</aside>';}
  function renderLibrary(){return'<section class="content-page page-shell">'+demoBar()+'<div class="library-headline"><div class="content-intro"><p class="eyebrow"><span class="red-dot"></span>THINGS WORTH KEEPING</p><h1>쌓여가는 <span>기억들.</span></h1><p>모아둔 것들은 여기, 언제든 다시 꺼낼 수 있게.</p></div><button class="button" data-action="new-note">'+icon('plus')+'새 기록</button></div><div class="library-layout">'+renderSidebar()+'<div class="library-main" id="library-results"></div></div></section>';}
  function renderLibraryResults(){const target=$('#library-results');if(!target)return;const list=results();target.innerHTML='<div class="results-top">'+typeFilters()+tools()+'</div>'+selectionToolbar(list.map(({record})=>record))+'<div class="results-meta"><span class="scope-label">'+(state.scope==='trash'?'휴지통':state.scope==='starred'?'고정한 기록':state.scope==='recent'?'최근 열어본':state.category==='all'?'모든 기록':esc(groupOf({category:state.category}).name))+' <strong>'+list.length+'</strong></span>'+(state.scope==='trash'?'<span>원본을 유지한 채 보관 중</span>':'<span>정리하지 않아도 괜찮아요</span>')+'</div>'+(list.length?'<div class="'+(state.layout==='grid'?'record-grid':'record-list')+'">'+list.slice(0,state.limit).map(state.layout==='grid'?card:listRow).join('')+'</div>'+(list.length>state.limit?'<div class="load-more"><button class="button" data-action="load-more">기록 더 보기 '+icon('plus')+'</button></div>':''):empty(state.scope==='trash'?'trash':state.kind!=='all'||state.category!=='all'?'search':'records')+watchButton(list));loadThumbnails();}
  function renderSpace(){return'<section class="space-page">'+demoBar()+evidenceBanner()+'<div class="space-topline"><div><h1>기억들이 이어지는 <span>공간.</span></h1><p>한 걸음 더 들어가면, 잊고 있던 기록을 만날지도 몰라요.</p></div><label class="space-search">'+icon('search')+'<input id="space-search" placeholder="이 공간에서 찾기" aria-label="3D 공간에서 기록 찾기" value="'+esc(state.query)+'"></label></div><div class="space-stage-wrap" id="space-stage"><nav class="space-breadcrumb" aria-label="공간 탐색 경로" id="space-breadcrumb"></nav><div id="space-scope-list" class="space-scope-list"></div><div class="space-view-actions"><button class="icon-button active" data-action="space-mode" data-mode="3d" aria-label="3D 공간" aria-pressed="true">'+icon('cube')+'</button><button class="icon-button" data-action="space-mode" data-mode="2d" aria-label="2D 지도" aria-pressed="false">'+icon('grid')+'</button></div><div class="space-bottom-controls"><button class="icon-button" data-action="space-home" aria-label="전체 공간 보기">'+icon('expand')+'</button><span class="control-divider"></span><button class="icon-button" data-action="space-zoom" data-step="-1" aria-label="축소">'+icon('minus')+'</button><button class="icon-button" data-action="space-zoom" data-step="1" aria-label="확대">'+icon('plus')+'</button><span class="control-divider"></span><span class="control-hint">드래그로 둘러보기 · 휠로 가까이</span></div><div class="space-legend">'+spaceLegend()+'</div><div class="space-status" id="space-status" aria-live="polite"></div>'+(!active().length?'<div class="space-empty"><p class="eyebrow">YOUR PERSONAL UNIVERSE</p><h2>여기서, 기억이 자라요.</h2><p>파일과 메모를 넣으면<br>나만의 작은 공간이 만들어져요.</p><div class="space-empty-actions"><button class="button primary" data-action="navigate" data-view="add">첫 기록 넣기 '+icon('plus')+'</button><button class="button" data-action="samples">샘플 공간 둘러보기</button></div></div>':'')+'</div></section>';}
  async function initSpace(){if(!$('#space-stage'))return;try{await DropSpace.load();if(state.view!=='space'||!$('#space-stage'))return;state.map=new DropSpace($('#space-stage'),{records:spaceRecords(),groups:visibleGroups(),query:state.query,match:(d,q)=>{
    const plan = DropSearch.prepare(q);
    return !plan.words.length || Boolean(DropSearch.find(d,plan,groupOf(d).name));
  },onOpen:openRecord,onScope:renderSpaceScope,icon,escape:esc});}catch{const target=$('#space-stage');if(target&&active().length)target.insertAdjacentHTML('beforeend','<div class="space-fallback">'+visibleGroups().map(g=>'<button class="button" data-action="space-fallback" data-category="'+esc(g.id)+'">'+esc(g.name)+'<small>'+active().filter(d=>categoryId(d)===g.id).length+'개 기록</small></button>').join('')+'</div>');}}
  function renderSpaceScope(scope){const list=$('#space-scope-list');if(!list)return;const graph=spaceRecords(),records=scope?graph.filter(d=>categoryId(d)===scope):[];list.innerHTML=scope?records.slice(0,10).map(d=>'<button class="space-scope-item" data-open="'+esc(d.id)+'">'+icon(kindIcon(d.kind))+'<span>'+esc(d.title)+'</span></button>').join(''):visibleGroups().filter(g=>graph.some(d=>categoryId(d)===g.id)).map(g=>'<button class="space-scope-item" data-action="space-enter" data-category="'+esc(g.id)+'"><i class="sidebar-dot" style="--dot:'+g.color+'"></i><span>'+esc(g.name)+'</span></button>').join('');}
  const primaryViews = ['add','find','study','space'];
  const routes = [...primaryViews,'library'];
  const study = DropStudy.create({
    list:() => state.records, get:DropStore.get, patch:updateRecord,
    request:DropPlanUI.study, message:DropPlanUI.message, makeId:id, escape:esc,
    openProof:async ({id,page,quote}) => {
      if (await openRecord(id,{page,quote})) $('.detail-body mark.is-current',overlay)?.scrollIntoView({block:'center'});
    },
  });
  function refreshHeader(){const count=active().length;$('#record-count').textContent=count;$('#record-count').title=state.demo?'샘플 '+count+'개':'내 기록 '+count+'개';const index=primaryViews.indexOf(state.view);$('.nav-indicator').style.transform='translateX('+Math.max(0,index)*100+'%)';$('.nav-indicator').style.opacity=index<0?'0':'1';$$('.main-nav a').forEach(a=>{a.classList.toggle('active',a.dataset.view===state.view);if(a.dataset.view===state.view)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});$('.history-link').classList.toggle('active',state.view==='library');document.title={add:'그냥 여기에.',find:'어렴풋해도, 괜찮아요.',study:'나의 공부',space:'기억이 이어지는 공간.',library:'쌓여가는 기억들.'}[state.view]+' — dropmyinfo';}
  function renderView(animate=true){state.map?.destroy();state.map=null;main.innerHTML=state.view==='add'?$('#capture-template').innerHTML:state.view==='find'?renderFind():state.view==='library'?renderLibrary():state.view==='study'?'<section id="study-page" class="content-page page-shell study-page"></section>':renderSpace();if(state.view==='find'){renderFrequentSearches();renderResults();}if(state.view==='library')renderLibraryResults();if(state.view==='add')renderCaptureExtras();if(state.view==='space')initSpace();if(state.view==='study')study.mount($('#study-page'));refreshHeader();paintIcons(main);if(animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches&&!document.documentElement.classList.contains('reduce-motion'))main.animate([{opacity:0,transform:'translateY(5px)'},{opacity:1,transform:'translateY(0)'}],{duration:200,easing:'ease-out'});}
  function navigate(view){hideMenu();if(!routes.includes(view))view='add';if(location.hash==='#'+view){state.view=view;renderView();}else location.hash=view;}
  let lastRoute;
  function resetStartupRoute() {
    if (!location.hash || location.hash === '#add') return;
    const url = new URL(location.href);
    url.hash = '';
    history.replaceState(history.state,'',url);
  }

  function onRoute() {
    finishSearch();
    const route = location.hash.slice(1);
    const next = route === 'trash' ? 'library' : routes.includes(route) ? route : 'add';
    if (next !== 'find') stopSemanticSearch();
    if (next === 'library' && (state.view !== 'library' || route === 'trash' || lastRoute === 'trash')) {
      state.query = '';
      state.kind = 'all';
      state.category = 'all';
      state.scope = route === 'trash' ? 'trash' : 'all';
    }
    if ((route === 'trash' || next === 'study') && state.demo) {
      state.demo = false;
      localStorage.removeItem('dmi.demo');
    }
    lastRoute = route;
    if (!['find','library'].includes(next)) recordSelection = null;
    if (next !== 'space') evidenceFocus = null;
    state.view = next;
    state.limit = 18;
    if (state.view !== 'library') state.scope = 'all';
    renderView();
    if (routeReady) window.scrollTo({ top: 0, behavior: 'instant' });
    routeReady = true;
  }
  function refreshDataView(){refreshHeader();if(state.view==='find'){const host=$('#find-categories');if(host)host.innerHTML=collectionCards();renderWatchUpdates();renderResults();}if(state.view==='library'){const sidebar=$('.library-sidebar');if(sidebar)sidebar.outerHTML=renderSidebar();renderLibraryResults();}if(state.view==='add')renderCaptureExtras();if(state.view==='study')study.refresh();if(state.view==='space'){const legend=$('.space-legend');if(legend)legend.innerHTML=spaceLegend();state.map?.updateRecords(spaceRecords(),visibleGroups());if(!state.map)renderView(false);}paintIcons();}
  function renderCaptureExtras(){renderIntake();const progress=$('#capture-progress');if(progress)progress.innerHTML=state.processing.map(p=>'<div class="processing-row"><span class="spinner"></span><span class="processing-title">'+esc(p.name)+'</span><span class="processing-status">'+esc(p.message)+'</span></div>').join('');const target=$('#capture-recents');if(!target)return;const list=state.records.filter(d=>!d.deletedAt).sort((a,b)=>b.createdAt-a.createdAt).slice(0,3);target.innerHTML=list.length?'<div class="capture-recents"><div class="section-line"><h2>방금 남긴 기억</h2><a class="text-link" href="#library">기록 모두 보기 ↗</a></div><div class="recent-grid">'+list.map(d=>'<button class="tiny-card" data-open="'+esc(d.id)+'">'+fileIcon(d)+'<span style="min-width:0"><strong>'+esc(d.title)+'</strong><small>'+(d.status==='reading'?'내용 읽는 중':d.status==='ready'?'내용을 읽었어요':'원본을 보관했어요')+'</small></span></button>').join('')+'</div></div>':'';}
  async function loadThumbnails(){for(const img of $$('img[data-thumb]')){try{const id=img.dataset.thumb;const url=await getAssetURL(id,await DropStore.preview(id));if(url&&img.isConnected)img.src=url;}catch{img.alt+=' · 미리보기를 준비하지 못했어요';}}}
  async function getAssetURL(value,preview){const key=preview?'preview:'+value:value;if(urls.has(key))return urls.get(key);const blob=preview || await DropStore.asset(value);if(!blob)return null;const url=URL.createObjectURL(blob);urls.set(key,url);return url;}
  async function updateRecord(value,change){const d=recordById(value);if(!d)return null;if(d.demo){Object.assign(d,change,{updatedAt:Date.now()});return d;}const updated=await DropStore.patch(value,change);if(updated){const at=state.records.findIndex(v=>v.id===value);if(at>=0)state.records[at]=updated;else state.records.push(updated);}return updated;}
  async function hashBlob(file){const b=await file.arrayBuffer();if(crypto.subtle)return [...new Uint8Array(await crypto.subtle.digest('SHA-256',b))].map(v=>v.toString(16).padStart(2,'0')).join('');return null;}
  async function readRecordFile(record, file, organize) {
    let extracted;
    try {
      extracted = await DropStore.extract(file);
    } catch (error) {
      extracted = { body:'', warning:error.name === 'PasswordException'
        ? '암호가 필요한 PDF예요. 원본은 보관했어요.' : error.message || '본문을 읽지 못했어요. 원본은 보관했어요.' };
    }
    if (extracted.preview) {
      const saved = await DropStore.savePreview(record.id,extracted.preview).catch(()=>false);
      if (saved) forgetAssetURL('preview:'+record.id);
    }
    const groups = await DropStore.getCategories();
    const summary = DropStore.excerpt(extracted.body);
    return updateRecord(record.id,current => {
      if (current.body && !extracted.body) return {status:'ready',warning:extracted.warning || ''};
      const classified = DropStore.classify(current.title+' '+extracted.body,current.kind,groups);
      return {
        tags:current.tagsManual?current.tags:classified.tags,
        category:current.categoryManual?current.category:classified.category,
        body:extracted.body, description:summary[0] || '', summary,
        sourceLabel:extracted.location || ((file.name.split('.').pop() || '파일').toUpperCase()+' · 원본'),
        status:extracted.body?'ready':'stored',
        warning:extracted.warning || '',
        partial:Boolean(extracted.partial),
        table:extracted.table || null,
        ocr:Boolean(extracted.ocr),
        ...(organize && extracted.body && !current.deletedAt ? { organization:{state:'queued'} } : {}),
      };
    });
  }

  function queueFiles(files) {
    const organize = autoEnabled();
    fileIntake = fileIntake.then(() => ingestFiles(files,organize)).catch(() => {
      toast('파일을 넣지 못했어요. 다시 시도해주세요.','error');
    });
  }

  async function ingestFiles(files,organize) {
    state.demo = false;
    localStorage.removeItem('dmi.demo');
    if (files.length > 50) {
      toast('한 번에 50개까지 넣을 수 있어요.','error');
      return;
    }
    for (const file of files) {
      if (file.size > 25*1024*1024) {
        toast(file.name+' · 25MB 이하 파일을 선택해주세요.','error');
        continue;
      }
      const job = { name:file.name,message:'원본 보관 중' };
      state.processing.push(job);
      renderCaptureExtras();
      let original;
      try {
        const hash = await hashBlob(file);
        const duplicate = hash && state.records.find(record => record.hash === hash && !record.deletedAt);
        if (duplicate) {
          latestIntakeId = duplicate.id;
          toast('이미 보관한 파일이에요. 자동 정리 상태를 확인해보세요.');
          continue;
        }
        const kind = DropStore.kindOf(file);
        const record = {
          id:id(), title:DropStore.cleanName(file.name), filename:file.name, mime:file.type || 'application/octet-stream',
          size:file.size, hash, kind, cover:kind==='note'?'note':'document', category:'uncategorized', tags:[kindName[kind]],
          description:'', body:'', summary:[], summaryMethod:'extractive', status:'reading', createdAt:Date.now(),
          updatedAt:Date.now(), notes:'', starred:false, deletedAt:null, readAt:0,
        };
        await DropStore.put(record,file);
        original = record;
        latestIntakeId = record.id;
        state.records.push(record);
        job.message = '내용 읽는 중';
        refreshDataView();
        const read = await readRecordFile(record,file,organize);
        if (read?.organization?.state === 'queued') runOrganizer();
        toast(file.name+'을 보관했어요.');
      } catch (error) {
        if (original) {
          await updateRecord(original.id,{status:'stored',warning:'본문을 저장하지 못했어요. 원본은 보관했어요.'}).catch(() => {});
          toast('원본을 보관했어요. 본문을 다시 읽어주세요.','error');
        } else toast('저장하지 못했어요. 보관 공간을 확인해주세요.','error');
      } finally {
        state.processing = state.processing.filter(entry => entry !== job);
        refreshDataView();
      }
    }
  }
  const linkReadWarnings = {
    link_restricted:'로그인이나 접근 권한이 필요한 링크예요. 주소를 보관했어요.',
    link_type:'이 링크에서는 본문을 읽을 수 없어요. 파일을 내려받아 넣으면 내용을 읽을 수 있어요.',
    link_large:'페이지가 너무 커서 주소를 보관했어요.',
    link_busy:'다른 링크를 읽고 있어요. 잠시 후 다시 시도해 주세요.',
    link_timeout:'읽는 시간이 초과됐어요. 주소를 보관했어요.',
    link_no_text:'공개 본문을 찾지 못했어요. 주소를 보관했어요.',
    link_invalid:'이 주소를 안전하게 읽을 수 없어요. 주소를 보관했어요.',
  };
  const linkSourceLabels = {web:'공개 웹 본문',google_doc:'Google Docs 본문',google_sheet:'Google Sheets 시트',
    youtube:'YouTube 공개 정보',instagram:'Instagram 공개 정보'};
  const sameLinkRead = (current,record) => current.url===record.url && current.readAttempt===record.readAttempt;
  const linkReadLock = id => 'drop-link-read:'+id;

  async function readSavedLink(record,{organize=false,rename=false}={}) {
    let updates;
    try {
      const response = await fetch('/api/local/link',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({url:record.url}),signal:AbortSignal.timeout(40000)});
      const captured = await response.json();
      if (!response.ok) throw new Error(linkReadWarnings[captured.error] || '공개 본문을 가져오지 못했어요. 주소를 보관했어요.');
      if (typeof captured.body!=='string' || !captured.body.trim() || !Object.hasOwn(linkSourceLabels,captured.provider)) throw new Error();
      const body = captured.body.slice(0,180000);
      const summary = DropStore.excerpt(body);
      updates = {
        status:'ready',body,summary,description:summary[0]||body.slice(0,110),
        sourceLabel:linkSourceLabels[captured.provider],partial:captured.partial===true,
        table:captured.content==='csv'?DropStore.parseDelimited(body,','):null,
        warning:captured.provider==='youtube'?'공개 영상 정보를 보관했어요. 자막을 검색하려면 자막 파일을 넣어주세요.':
          captured.provider==='instagram'?'가져올 수 있는 공개 게시물 정보를 보관했어요.':'',
        ...(organize && captured.content!=='metadata'?{organization:{state:'queued'}}:{}),
      };
      if (rename && typeof captured.title==='string' && captured.title.trim()) updates.title=captured.title.trim().slice(0,180);
    } catch (error) {
      updates={status:'stored',warning:error.message && Object.values(linkReadWarnings).includes(error.message)
        ? error.message : '공개 본문을 가져오지 못했어요. 주소를 보관했어요.'};
    }
    const groups = updates.body ? await DropStore.getCategories() : null;
    const result = await updateRecord(record.id,current => {
      if (!sameLinkRead(current,record)) return null;
      const saved = {...updates,readAttempt:null};
      if (saved.body) {
        const classified = DropStore.classify((saved.title || current.title)+' '+saved.body,current.kind,groups);
        if (!current.tagsManual) saved.tags=classified.tags;
        if (!current.categoryManual) saved.category=classified.category;
      } else if (current.body) saved.status='ready';
      if (current.title!==record.title) delete saved.title;
      if (current.deletedAt) delete saved.organization;
      return saved;
    });
    if (!result) return;
    publishOrganization(result);
    if (state.detail===record.id && state.tab==='original') await renderDetailBody();
    if (result.organization?.state==='queued' && !result.deletedAt) runOrganizer();
  }

  function startLinkRead(record,options) {
    const read = () => readSavedLink(record,options);
    const pending = navigator.locks ? navigator.locks.request(linkReadLock(record.id),read) : read();
    return pending.catch(async () => {
      const failed = await updateRecord(record.id,current=>sameLinkRead(current,record) ?
        {status:'stored',readAttempt:null,warning:'읽은 본문을 저장하지 못했어요. 주소를 보관했어요.'} : null).catch(()=>null);
      if (failed) publishOrganization(failed);
    });
  }

  async function retryLink(value) {
    const item = await updateRecord(value,current=>current.url && !current.deletedAt && current.status==='stored' ?
      {status:'reading',readAttempt:id(),warning:''} : null);
    if (!item) return;
    publishOrganization(item);
    if (state.detail===value) await renderDetailBody();
    await startLinkRead(item,{organize:!item.body && autoEnabled()});
  }

  async function saveText(text,title,{organize=autoEnabled()}={}) {
    const value=text.trim();
    if (!value) {toast('남기고 싶은 내용을 적어주세요.');return null;}
    state.demo=false;
    localStorage.removeItem('dmi.demo');
    let url;
    try {if (/^https?:\/\/\S+$/i.test(value)) url=new URL(value);} catch {}
    const body=url?'':value;
    const kind=url?'link':'note';
    const classified=DropStore.classify((title||'')+' '+value,kind,await DropStore.getCategories());
    const name=title?.trim()||(url?url.hostname.replace(/^www\./,'')+'에 남겨둔 링크':value.split('\n')[0].replace(/^#+\s*/,'').slice(0,60));
    const asset=new Blob([value],{type:'text/plain;charset=utf-8'});
    const readLink=Boolean(url && location.protocol!=='file:');
    const record={
      id:id(),title:name||'이름 없는 메모',filename:(name||'메모')+(url?'.url':'.md'),mime:'text/plain',
      size:asset.size,kind,cover:url?'link':'note',...classified,description:url?'다시 보고 싶은 링크를 보관했어요.':DropStore.excerpt(body)[0]||body.slice(0,110),
      body,summary:DropStore.excerpt(body),summaryMethod:'extractive',url:url?.href||null,sourceLabel:url?'저장한 링크':'직접 쓴 메모',
      status:url?(readLink?'reading':'stored'):'ready',warning:url&&!readLink?'Docker로 실행하면 공개 링크 본문을 읽을 수 있어요.':'',
      createdAt:Date.now(),updatedAt:Date.now(),notes:'',starred:false,deletedAt:null,readAt:0,
      ...(readLink?{readAttempt:id()}:{}),
      ...(organize && body?{organization:{state:'queued'}}:{}),
    };
    try {
      await DropStore.put(record,asset);
      state.records.unshift(record);
      latestIntakeId=record.id;
      refreshDataView();
      if (readLink) startLinkRead(record,{organize,rename:!title?.trim()});
      if (record.organization) runOrganizer();
      toast(url?'링크를 여기에 남겨뒀어요.':'생각을 잘 보관했어요.');
      return record;
    } catch {toast('저장 공간을 확인해주세요. 기록이 저장되지 않았어요.','error');return null;}
  }

  async function submitCapture(event) {
    event.preventDefault();
    const form = event.target;
    const input = $('#capture-input',form);
    const value = input.value;
    if (!await saveText(value) || !input.isConnected || input.value!==value) return;
    input.value = '';
    input.style.height = '';
    $('.round-submit',form).disabled = true;
  }
  function toast(message,type='success',undo=null){const el=document.createElement('div');el.className='toast '+(type==='error'?'error':'');el.innerHTML=icon(type==='error'?'info':'check')+'<span>'+esc(message)+'</span>'+(undo?'<button>되돌리기</button>':'');if(undo)$('button',el).onclick=()=>{undo();remove();};const stack=$('#toast-root');stack.append(el);while(stack.children.length>2)stack.firstElementChild.remove();const timer=setTimeout(remove,undo?6500:3500);function remove(){clearTimeout(timer);el.classList.add('exiting');setTimeout(()=>el.remove(),210);}return remove;}
  function openLayer(html,type,drawer=false,label){savePendingNote();releaseDetailFind();clearTimeout(closeTimer);state.lastFocus=document.activeElement;state.layer++;state.modal=type;overlay.innerHTML='<div class="overlay-backdrop" data-action="close-overlay"></div><section class="'+(drawer?'detail-drawer':'modal '+(type==='editor'?'editor-modal':type==='quick'?'quick-search-modal':''))+'" role="dialog" aria-modal="true" aria-label="'+esc(label||{detail:'기록 상세',editor:'새 메모',quick:'빠른 검색',settings:'설정',categories:'카테고리 관리','category-delete':'카테고리 삭제','permanent-delete':'기록 영구 삭제',help:'사용 안내',collection:'검색 모아두기'}[type]||'안내')+'">'+html+'</section>';document.body.style.overflow='hidden';requestAnimationFrame(()=>{const b=$('.overlay-backdrop',overlay);b?.classList.add('visible');if(!overlay.contains(document.activeElement))$('button,input,textarea,[contenteditable]',overlay)?.focus({preventScroll:true});});}
  function closeLayer(immediate=false){savePendingNote();releaseDetailFind();clearTimeout(closeTimer);const layer=state.layer;$('.overlay-backdrop',overlay)?.classList.remove('visible');state.modal=null;state.detail=null;document.body.style.overflow='';if(immediate){overlay.innerHTML='';return;}closeTimer=setTimeout(()=>{if(layer===state.layer){overlay.innerHTML='';state.lastFocus?.focus?.({preventScroll:true});}},240);}
  function modalHeader(title){return'<div class="modal-header"><h2>'+title+'</h2><button class="icon-button" data-action="close-overlay" aria-label="닫기">'+icon('close')+'</button></div>';}
  function nameForCategory(value) {
    return typeof value === 'string' ? value.trim().replace(/\s+/g,' ').slice(0,64) : '';
  }

  function categoryDefinition(id, name, color) {
    const seed = DropData.groups.find(group => group.id === id && group.name === name);
    return seed || { id, name, short:name, color, symbol:'◌', topics:unassigned.topics };
  }

  async function mergeBackupCategories(saved) {
    const remapped = new Map();
    if (!Array.isArray(saved)) return remapped;
    const incoming = saved.slice(0,2000).filter(group =>
      typeof group?.id === 'string' && /^[A-Za-z0-9-]{1,96}$/.test(group.id) &&
      group.id !== 'all' && group.id !== unassigned.id && nameForCategory(group.name) &&
      queryKey(group.name) !== queryKey(unassigned.name));
    if (!incoming.length && saved.length) return remapped;
    categories = await DropStore.updateCategories(current => {
      const fresh = !state.records.length && current === DropData.groups;
      const merged = fresh ? [] : [...current];
      for (const group of incoming) {
        const name = nameForCategory(group.name);
        const existing = merged.find(item => item.id === group.id || queryKey(item.name) === queryKey(name));
        if (existing) {
          remapped.set(group.id,existing.id);
          continue;
        }
        const color = /^#[0-9a-f]{6}$/i.test(group.color) ? group.color : categoryColors[merged.length % categoryColors.length];
        // A fresh library can preserve IDs. A merge must not reuse a deleted category's ID.
        const newId = fresh ? group.id : id();
        merged.push(categoryDefinition(newId,name,color));
        remapped.set(group.id,newId);
      }
      return merged;
    });
    return remapped;
  }

  function showCategoryManager(editing = '') {
    const rows = categories.map(group => {
      const key = esc(group.id);
      const count = state.records.filter(record => record.category === group.id && !record.deletedAt).length;
      const color = '<i class="sidebar-dot" style="--dot:'+group.color+'"></i>';
      if (group.id === editing) {
        return '<form class="category-manager-row" data-category-form data-category-id="'+key+'">'+color+
          '<input id="category-edit-name" class="text-input" maxlength="64" aria-label="카테고리 이름" required value="'+esc(group.name)+'">'+
          '<button class="button primary" type="submit">저장</button>'+
          '<button class="button" data-action="manage-categories">취소</button></form>';
      }
      const isSeed = DropData.groups.some(seed => seed.id === group.id && seed.name === group.name);
      const hint = isSeed ? '<small>예시 · '+esc(categoryExamples[group.id])+'</small>' : '';
      return '<div class="category-manager-row">'+color+'<div class="category-manager-name"><strong>'+esc(group.name)+
        '</strong>'+hint+'</div><small class="category-member-count">'+count+'개</small>'+
        '<button class="button" data-action="rename-category" data-id="'+key+'">이름 변경</button>'+
        '<button class="button permanent-delete" data-action="request-category-delete" data-id="'+key+'">삭제</button></div>';
    }).join('');
    openLayer(modalHeader('카테고리 관리')+'<div class="modal-body category-manager">'+
      '<p>제목이나 본문에 내가 정한 카테고리 이름이 있으면 그 카테고리로 분류해요. 그 외에는 아래 기본 카테고리의 키워드를 참고해요.</p>'+
      '<form class="category-create" data-category-form><input class="text-input" id="category-new-name" maxlength="64" '+
      'aria-label="새 카테고리 이름" placeholder="새 카테고리 이름" required><button class="button primary" type="submit">추가</button></form>'+
      '<div class="category-manager-list">'+(rows || '<p>카테고리를 추가해 자료를 분류해보세요.</p>')+'</div></div>','categories');
    if (editing) requestAnimationFrame(() => {
      const input = $('#category-edit-name');
      input?.focus();
      input?.select();
    });
  }

  async function saveCategory(form) {
    const input = $('input',form);
    const name = nameForCategory(input.value);
    const editing = form.dataset.categoryId;
    const button = $('button[type=submit]',form);
    if (button.disabled) return;
    try {
      button.disabled = true;
      categories = await DropStore.updateCategories(current => {
        if (!name || queryKey(name) === queryKey(unassigned.name)) throw new Error('다른 카테고리 이름을 입력해주세요.');
        if (current.some(group => group.id !== editing && queryKey(group.name) === queryKey(name))) {
          throw new Error('이미 같은 이름의 카테고리가 있어요.');
        }
        if (editing) {
          if (!current.some(group => group.id === editing)) throw new Error('카테고리를 찾지 못했어요.');
          return current.map(group => group.id === editing ? categoryDefinition(group.id,name,group.color) : group);
        }
        return [...current, categoryDefinition(id(),name,categoryColors[current.length % categoryColors.length])];
      });
      refreshDataView();
      if (form.isConnected) showCategoryManager();
      toast(editing ? '카테고리 이름을 변경했어요.' : '카테고리를 추가했어요.');
    } catch (error) {
      toast(error.message || '카테고리를 저장하지 못했어요.','error');
      input.focus();
    } finally { button.disabled = false; }
  }

  function showCategoryDeletion(value) {
    const group = categories.find(group => group.id === value);
    if (!group) return;
    openLayer(modalHeader('카테고리 삭제')+'<div class="modal-body"><p><strong>'+esc(group.name)+'</strong></p>'+
      '<p>이 카테고리의 자료는 미분류로 이동합니다.</p></div>'+
      '<div class="modal-footer"><button class="button" data-action="manage-categories">취소</button>'+
      '<button class="button permanent-delete" data-action="confirm-category-delete" data-id="'+esc(value)+'">카테고리 삭제</button></div>','category-delete');
  }

  async function deleteCategory(button) {
    if (button.disabled) return;
    const removed = button.dataset.id;
    button.disabled = true;
    try {
      categories = await DropStore.updateCategories(current => current.filter(group => group.id !== removed), removed);
      state.records = await DropStore.all();
      if (state.category === removed) state.category = 'all';
      state.collections = state.collections.map(collection => collection.category === removed
        ? { ...collection, category:unassigned.id } : collection);
      try { localStorage.setItem('dmi.collections',JSON.stringify(state.collections)); } catch {}
      refreshDataView();
      if (button.isConnected) showCategoryManager();
      toast('카테고리를 삭제했어요.');
    } finally { button.disabled = false; }
  }

  function categoryOptions(selected) {
    return [unassigned,...categories].map(group =>
      '<option value="'+esc(group.id)+'"'+(group.id === selected ? ' selected' : '')+'>'+esc(group.name)+'</option>').join('');
  }

  function categoryField(record) {
    const category = groupOf(record);
    const current = '<span data-detail-category>'+esc(category.name)+'</span>';
    const field = record.demo ? current : '<select class="sort-select detail-category" id="detail-category" aria-label="자료 카테고리" '+
      'data-id="'+esc(record.id)+'">'+categoryOptions(category.id)+'</select>';
    return '<dt>'+icon('folder')+'카테고리</dt><dd>'+field+'</dd>';
  }

  async function saveRecordCategory(select) {
    const record = recordById(select.dataset.id);
    if (!record || record.demo) return;
    const previous = categoryId(record);
    select.disabled = true;
    try {
      const category = select.value;
      const latest = await DropStore.getCategories();
      if (category !== unassigned.id && !latest.some(group => group.id === category)) {
        throw new Error('카테고리를 찾지 못했어요. 다시 열어주세요.');
      }
      const saved = await updateRecord(record.id,{ category, categoryManual:true, topic:'' });
      if (!saved) throw new Error('기록을 찾지 못했어요.');
      categories = latest;
      const label = $('[data-detail-category]',overlay);
      if (select.isConnected && label) label.textContent = groupOf(saved).name;
      refreshDataView();
      toast('자료 카테고리를 저장했어요.');
    } catch (error) {
      select.value = previous;
      toast(error.message || '자료 카테고리를 저장하지 못했어요.','error');
    } finally { select.disabled = false; }
  }
  function permanentDeleteButton(record) {
    if (!record.deletedAt || record.demo) return '';
    return '<button type="button" class="button permanent-delete" data-action="request-delete" data-id="'+esc(record.id)+'">'+
      icon('trash')+'영구 삭제</button>';
  }

  function showDeleteConfirmation(value) {
    const record = recordById(value);
    if (!record?.deletedAt || record.demo) return;
    openLayer(modalHeader('기록 영구 삭제')+
      '<div class="modal-body"><p><strong>'+esc(record.title)+'</strong></p>'+
      '<p>Drop에 보관된 원본과 내용이 삭제되며 복원할 수 없어요.</p></div>'+
      '<div class="modal-footer"><button class="button" data-action="cancel-delete" data-id="'+esc(value)+'">취소</button>'+
      '<button class="button permanent-delete" data-action="confirm-delete" data-id="'+esc(value)+'" data-deleted-at="'+
      esc(record.deletedAt)+'">영구 삭제</button></div>','permanent-delete');
  }

  async function confirmPermanentDelete(button) {
    if (state.modal !== 'permanent-delete' || button.disabled) return;
    const value = button.dataset.id;
    button.disabled = true;
    try {
      const removed = await DropStore.removeTrashed(value, Number(button.dataset.deletedAt));
      const current = removed ? null : await DropStore.get(value);
      if (current) state.records = state.records.map(record => record.id === value ? current : record);
      else forgetRecords([value]);
      if (overlay.contains(button)) closeLayer();
      refreshDataView();
      if (removed) toast('기록과 원본을 영구 삭제했어요.');
      else toast('기록의 보관 상태가 바뀌었어요. 휴지통을 다시 확인해주세요.');
    } finally {
      button.disabled = false;
    }
  }
  function markdown(text){let html='';let inList=false;for(const line of String(text||'').split('\n')){if(line.startsWith('- ')){if(!inList){html+='<ul>';inList=true;}html+='<li>'+esc(line.slice(2))+'</li>';continue;}if(inList){html+='</ul>';inList=false;}if(line.startsWith('### '))html+='<h3>'+esc(line.slice(4))+'</h3>';else if(line.startsWith('## ')||line.startsWith('# '))html+='<h2>'+esc(line.replace(/^#+\s*/,''))+'</h2>';else if(line.trim())html+='<p>'+esc(line)+'</p>';}if(inList)html+='</ul>';return html;}
  function related(d){return active().filter(v=>v.id!==d.id).map(v=>({d:v,n:v.tags.filter(t=>d.tags.includes(t)).length+(categoryId(v)===categoryId(d) ? .6 : 0)})).filter(v=>v.n>0).sort((a,b)=>b.n-a.n).slice(0,3).map(v=>v.d);}
  async function savePendingNote() {
    if (!pendingNote) return;
    const { id,text,editor,status,timer } = pendingNote;
    pendingNote = null;
    clearTimeout(timer);
    try {
      if (!await updateRecord(id,{notes:text})) throw new Error('기록을 찾지 못했어요.');
      if (editor.value === text) status.textContent = '저장됐어요.';
      refreshDataView();
    } catch {
      if (editor.value === text) status.textContent = '저장하지 못했어요. 다시 입력하면 저장을 시도해요.';
      toast('메모를 저장하지 못했어요.','error');
    }
  }

  function setDetailPanel(name) {
    const drawer = $('.detail-drawer',overlay);
    if (!drawer) return;
    if (name!=='notes') savePendingNote();
    for (const [key,panelId,toggle] of [['notes','detail-note-panel','.detail-notes-toggle'],['answer','detail-answer-panel','.answer-link']]) {
      const open = name===key;
      $('#'+panelId,drawer).hidden = !open;
      drawer.classList.toggle(key+'-open',open);
      $(toggle,drawer)?.setAttribute('aria-expanded',String(open));
    }
  }

  function revealDetailReader() {
    if (!matchMedia('(max-width:819px)').matches) return;
    const reader = $('.drawer-content',overlay);
    const tabs = $('.detail-tabs',reader);
    const offset = tabs.getBoundingClientRect().top-reader.getBoundingClientRect().top;
    if (offset>0) reader.scrollTop += offset;
  }

  function toggleDetailNotes() {
    const opening = $('#detail-note-panel',overlay).hidden;
    setDetailPanel(opening?'notes':null);
    if (opening) {
      revealDetailReader();
      $('#detail-notes',overlay).focus({preventScroll:true});
    }
  }

  async function openRecord(value,{tab='original',page=null,quote='',answer=null}={}) {
    const record = recordById(value);
    if (!record || answer && (answer!==answerSession || state.modal!=='detail' || !answer.ids.includes(value) || !canAnswer(record))) return false;
    const previous = state.detail;
    const layer = state.layer;
    const modal = state.modal;
    const request = ++recordOpenRequest;
    savePendingNote();
    hideMenu();
    const d = await updateRecord(value,{readAt:Date.now()}) || record;
    if (recordOpenRequest!==request || state.layer!==layer || state.modal!==modal || answer && (answer!==answerSession || !canAnswer(d))) return false;
    state.map?.select(value);
    state.detail = value;
    state.tab = tab;
    state.sourcePage = Number.isInteger(page) && page > 0 && page <= 80 ? page : null;
    state.bodyQuery = quote;
    if (!answer || previous!==value) renderRecordDrawer(d,Boolean(answer));
    const source = $('#answer-source',overlay);
    if (answer && source) source.value = value;
    await renderDetailBody();
    if (recordOpenRequest!==request || state.detail!==value || state.modal!=='detail') return false;
    if (answer && previous!==value) revealDetailReader();
    refreshHeader();
    return true;
  }

  function renderRecordDrawer(d,keepPanels) {
    const value = d.id;
    const neighbors = related(d);
    const toolbar = '<div class="breadcrumb-label">'+icon('folder')+
      '<span data-detail-category>'+esc(groupOf(d).name)+'</span><span>›</span>기록'+(d.demo?' · 샘플':'')+'</div>'+
      '<div class="drawer-actions"><button class="button detail-notes-toggle" type="button" data-action="toggle-detail-notes"'+
        ' aria-expanded="false" aria-controls="detail-note-panel">내 메모</button>'+
      '<button class="icon-button '+(d.starred?'active':'')+'" data-action="pin" data-id="'+esc(value)+'" aria-label="기록 고정">'+icon('star')+'</button>'+
      '<button class="icon-button" data-action="download" data-id="'+esc(value)+'" aria-label="원본 다운로드">'+icon('download')+'</button>'+
      '<button class="icon-button" data-action="'+(d.deletedAt?'restore':'trash')+'" data-id="'+esc(value)+'" aria-label="'+
        (d.deletedAt?'기록 복원':'휴지통으로 이동')+'">'+icon(d.deletedAt?'restore':'trash')+'</button>'+
      '<button class="icon-button" data-action="close-overlay" aria-label="닫기">'+icon('close')+'</button></div>';
    const noteEditor = '<h2 id="detail-note-title">내 메모</h2><textarea class="detail-notes" id="detail-notes" aria-label="이 기록의 내 메모"'+
      ' aria-describedby="note-saved" placeholder="자료를 보며 떠오른 생각을 남겨보세요."></textarea>'+
      '<p class="note-saved" id="note-saved" role="status">입력하면 자동으로 저장돼요.</p>';
    const reader = '<div class="detail-type">'+icon(kindIcon(d.kind))+' '+esc(d.sourceLabel||kindName[d.kind])+
        (d.demo?'<span class="sample-badge">샘플 기록</span>':'')+'</div>'+
      '<h1 class="detail-title" contenteditable="plaintext-only" role="textbox" aria-label="기록 제목" data-title-id="'+esc(value)+'">'+esc(d.title)+'</h1>'+
      '<dl class="detail-meta"><dt>'+icon('calendar')+'저장한 날</dt><dd>'+dateLabel(d.createdAt,true)+'</dd>'+categoryField(d)+
        '<dt>'+icon('tag')+'함께 묶인 말</dt><dd class="detail-tags">'+d.tags.map(t=>'<span class="detail-tag">'+esc(t)+'</span>').join('')+
        '<button class="text-link" data-action="edit-tags" data-id="'+esc(value)+'">수정</button></dd><dt>'+icon('shield')+'보관 상태</dt><dd>'+
        esc(d.demo?'예시로 만든 기록':d.status==='ready'?(d.partial?'본문 일부 읽기 · 원본 보관':'본문 읽기 완료 · 원본 보관'):
          d.status==='reading'?'내용 읽는 중 · 원본 보관':'원본 보관')+'</dd>'+
        (d.url?'<dt>'+icon('link')+'원래 주소</dt><dd><a href="'+esc(d.url)+'" target="_blank" rel="noopener noreferrer">'+
          esc(d.url.length>55?d.url.slice(0,55)+'…':d.url)+' '+icon('external')+'</a></dd>':'')+'</dl>'+permanentDeleteButton(d)+
      '<div class="detail-tabs" role="group" aria-label="자료 내용 보기"><button class="detail-tab" data-action="detail-tab" data-tab="original">원문</button>'+
        '<button class="detail-tab" data-action="detail-tab" data-tab="summary">요약</button>'+
        (!d.demo&&!d.deletedAt?'<button class="detail-tab" data-action="detail-tab" data-tab="workflow">활용</button>':'')+
        (canAnswer(d)?'<button class="detail-tab answer-link" data-action="ask-record" data-id="'+esc(value)+'"'+
          ' aria-controls="detail-answer-panel" aria-expanded="false">자료에 질문</button>':'')+'</div>'+
      '<div id="detail-view"></div><div class="related-section"><h3>이 기록과 함께 보면 좋은 것들</h3>'+
        neighbors.map(v=>'<button class="related-record" data-open="'+esc(v.id)+'">'+fileIcon(v)+'<span><strong>'+esc(v.title)+
          '</strong><small>'+esc(v.tags.filter(t=>d.tags.includes(t)).join(' · ')||groupOf(v).name)+'</small></span>'+icon('arrow-up-right')+'</button>').join('')+
        (neighbors.length?'':'<p class="settings-info">비슷한 주제의 기록이 쌓이면 여기에 이어져요.</p>')+'</div>';
    if (keepPanels) {
      const drawer = $('.detail-drawer',overlay);
      $('.drawer-toolbar',drawer).innerHTML = toolbar;
      const content = $('.drawer-content',drawer);
      content.innerHTML = reader;
      content.scrollTop = 0;
      $('#detail-note-panel',drawer).innerHTML = noteEditor;
      setDetailPanel(drawer.classList.contains('answer-open')?'answer':drawer.classList.contains('notes-open')?'notes':null);
      paintIcons(drawer);
    } else {
      openLayer('<div class="drawer-toolbar">'+toolbar+'</div><div class="drawer-workspace">'+
        '<section class="detail-note-panel" id="detail-note-panel" aria-labelledby="detail-note-title" hidden>'+noteEditor+'</section>'+
        '<section class="detail-answer-panel" id="detail-answer-panel" aria-labelledby="detail-answer-title" hidden></section>'+
        '<div class="drawer-content">'+reader+'</div></div>','detail',true);
    }
    const editor = $('#detail-notes',overlay);
    const status = $('#note-saved',overlay);
    editor.value = d.notes || '';
    editor.addEventListener('input',() => {
      clearTimeout(pendingNote?.timer);
      status.textContent = '저장 중…';
      pendingNote = { id:value,text:editor.value,editor,status,timer:setTimeout(savePendingNote,450) };
    });
    editor.addEventListener('blur',savePendingNote);
  }

  async function renderDetailBody(){const d=recordById(state.detail),target=$('#detail-view');if(!d||!target)return;if(state.tab!=='original')releaseDetailFind();$$('.detail-tab',overlay).forEach(b=>b.classList.toggle('active',b.dataset.tab===state.tab));if(state.tab==='workflow'){target.innerHTML=renderWorkflow(d);return;}if(state.tab==='summary'){const summary=d.summary?.length?d.summary:DropStore.excerpt(d.body);target.innerHTML='<section id="organization-panel">'+organizationSummary(d)+'</section><div class="detail-body">'+(summary.length?'<div class="summary-intro">'+icon('sparkles')+(d.demo?'샘플 자료의 핵심을 모았어요.':'원문에서 중요한 부분을 발췌했어요.')+'</div><ul class="summary-points">'+summary.map((s,i)=>'<li>'+esc(s)+'<button class="summary-source" data-action="source-jump">'+(i+1)+'</button></li>').join('')+'</ul><p class="provenance">'+(d.demo?'개념 예시를 위해 작성한 샘플 요약입니다.':'AI 생성 요약이 아닌 원문 발췌입니다. AI 연결은 설정에서 확인할 수 있어요.')+'</p>':'<p>아직 본문을 읽지 못해 요약을 준비하지 못했어요.</p><p class="provenance">'+esc(d.warning||'원본을 열어 내용을 확인할 수 있어요.')+'</p><button class="button" data-action="download" data-id="'+esc(d.id)+'">'+icon('download')+'원본 내려받기</button>')+'</div>';if (!d.demo && !d.deletedAt && d.body?.trim()) {
      const ai = document.createElement('div');
      ai.className = 'detail-body';
      target.append(ai);
      DropPlanUI.fillSummary(ai, d.body);
    }return;}
    await renderOriginal(d,target);
  }

  function linkEmbed(value) {
    let url;
    try {url=new URL(value);} catch {return null;}
    const host=url.hostname;
    if (['youtube.com','www.youtube.com','m.youtube.com','youtu.be'].includes(host)) {
      const id=host==='youtu.be'?url.pathname.slice(1):url.pathname==='/watch'?url.searchParams.get('v'):
        url.pathname.match(/^\/(?:shorts|live|embed)\/([-\w]+)\/?$/)?.[1];
      if (/^[A-Za-z0-9_-]{11}$/.test(id||'')) return {kind:'youtube',url:'https://www.youtube-nocookie.com/embed/'+id};
    }
    if (host==='www.instagram.com' || host==='instagram.com') {
      const post=url.pathname.match(/^\/(p|reel|tv)\/([A-Za-z0-9_-]{1,32})\/?$/);
      if (post) return {kind:'instagram',url:'https://www.instagram.com/'+post[1]+'/'+post[2]+'/embed/'};
    }
    return null;
  }

  function linkActions(record) {
    if (!record.url) return '';
    const embed=linkEmbed(record.url);
    return '<div class="detail-link-actions"><a class="button" href="'+esc(record.url)+'" target="_blank" rel="noopener noreferrer">웹 원문 열기</a>'+
      (!record.demo && !record.deletedAt && record.status==='stored' && location.protocol!=='file:'?
        '<button class="button" data-action="retry-link" data-id="'+esc(record.id)+'">링크 본문 다시 읽기</button>':'')+
      (embed?'<button class="button" data-action="show-link-media" data-id="'+esc(record.id)+'">여기서 미리보기</button>':'')+
      '</div>'+(embed?'<div class="detail-link-media" id="detail-link-media" hidden></div>':'')+
      '<p class="provenance">'+esc(record.status==='reading'?'링크 내용을 읽고 있어요.':record.sourceLabel || '저장한 링크')+'</p>';
  }

  function showLinkMedia(id) {
    const record=recordById(id),target=$('#detail-link-media',overlay);
    const media=record?.url && linkEmbed(record.url);
    if (!media || !target || state.detail!==id) return;
    const frame=document.createElement('iframe');
    frame.src=media.url;
    frame.title=record.title+' 미리보기';
    frame.className='detail-embed '+media.kind;
    frame.sandbox='allow-scripts allow-same-origin allow-presentation';
    frame.referrerPolicy='strict-origin-when-cross-origin';
    frame.allowFullscreen=true;
    target.hidden=false;
    target.replaceChildren(frame);
  }

  async function renderOriginal(record,target) {
    const preview = !record.demo && await DropStore.preview(record.id);
    const isPdf = !record.demo && (record.mime==='application/pdf' || preview?.type==='application/pdf') && location.protocol!=='file:';
    const isImage = !record.demo && record.kind==='image';
    const url = isPdf || isImage ? await getAssetURL(record.id,preview) : null;
    if (!target.isConnected || state.detail!==record.id || state.tab!=='original') return;
    const page = state.sourcePage;
    const pdf = isPdf && url;
    const media = pdf ? '<div id="pdf-native-preview"><iframe src="'+url+'#toolbar=0'+(page?'&amp;page='+page:'')+
      '" title="'+esc(record.title)+(preview?' PDF 변환 미리보기':' PDF 원본')+'"></iframe></div><div id="pdf-match-preview" hidden><div class="pdf-find-scroll" tabindex="0" aria-label="PDF 검색 미리보기"></div>'+
      '<p class="pdf-find-excerpt" hidden></p></div>' : isImage && url ? '<img src="'+url+'" alt="'+esc(record.title)+'">' : '';
    const searchable = Boolean(record.body || pdf || record.table?.length);
    const searchUI = searchable ? '<div class="detail-text-search document-find-bar" role="search" aria-label="이 기록 안에서 찾기">'+icon('search')+
      '<input id="body-search" maxlength="300" placeholder="이 기록 안에서 찾기" value="'+esc(state.bodyQuery)+'" aria-label="현재 기록 본문 검색" autocomplete="off">'+
      '<span role="status"></span><button type="button" class="icon-button" data-find-step="-1" aria-label="이전 일치 항목" disabled>'+icon('arrow-left')+'</button>'+
      '<button type="button" class="icon-button" data-find-step="1" aria-label="다음 일치 항목" disabled>'+icon('arrow-right')+'</button></div>' : '';
    const extracted = record.body ? markdown(record.body) : '';
    const table = record.table?.length ? '<div class="detail-table-wrap"><table class="detail-table">'+record.table.slice(0,80).map((row,i) => {
      const tag = i===0 ? 'th' : 'td';
      return '<tr>'+row.slice(0,12).map(cell => '<'+tag+'>'+esc(cell)+'</'+tag+'>').join('')+'</tr>';
    }).join('')+'</table></div>' : '';
    const warning = '<p>'+esc(record.warning || '원본을 보관하고 있어요. 내려받아 확인할 수 있어요.')+
      '</p><button class="button" data-action="download" data-id="'+esc(record.id)+'">'+icon('download')+'원본 내려받기</button>';
    const notice = record.body && record.warning && (record.url || !preview && /\.hwpx?$/i.test(record.filename)) ?
      '<p class="provenance">'+esc(record.warning)+'</p>' : '';
    const text = media && !record.ocr ? '' : (media && record.ocr ? '<h3>OCR로 읽은 글</h3>' : '')+(table || extracted || warning)+notice;
    const fallback = (table || pdf && !record.ocr) && extracted ? '<div id="document-find-fallback" hidden>'+extracted+'</div>' : '';
    const readerAction = !record.demo && !record.deletedAt &&
      (canReadAgain(record) || !preview && record.status==='ready' && previewable(record)) ?
      '<button class="button" data-action="retry-read" data-id="'+esc(record.id)+'">'+(record.body?'미리보기 만들기':'본문 다시 읽기')+'</button> ' : '';
    releaseDetailFind();
    target.innerHTML = searchUI+'<div class="detail-body">'+linkActions(record)+media+'<div id="document-find-content">'+text+'</div>'+fallback+readerAction+
      '<p class="provenance">'+(record.demo?'이 내용은 화면을 살펴보기 위해 작성한 샘플 원문이에요.':
        record.url?'저장한 주소에서 웹 원문을 열 수 있어요.':record.partial?'원본은 전체 보관되어 있고, 검색용 본문은 일부만 준비되어 있어요.':record.body?
          '보관한 원본에서 읽은 내용이에요. 원본 파일은 그대로 내려받을 수 있어요.':'원본 보관 · '+formatSize(record.size||0))+'</p></div>';
    if (!searchable) return;
    detailFind = DropDocumentFind.mount({
      bar:$('.document-find-bar',target),content:$('#document-find-content',target),fallback:$('#document-find-fallback',target),
      initialPage:page,ocr:record.ocr,onQuery:value => {state.bodyQuery=value;},
      pdf:pdf ? {nativePreview:$('#pdf-native-preview',target),preview:$('#pdf-match-preview',target),source:record.body || '',
        load:async () => {
          const original = preview || await DropStore.asset(record.id);
          return DropStore.openPdf(new Uint8Array(await original.arrayBuffer()));
        }} : null,
    });
  }
  function showEditor(){let draft={};try{draft=JSON.parse(localStorage.getItem('dmi.draft')||'null')||{};}catch{}openLayer(modalHeader('새로운 기억 남기기')+'<div class="modal-body"><input class="editor-title" id="editor-title" maxlength="180" placeholder="제목 없이 시작해도 괜찮아요" aria-label="메모 제목" value="'+esc(draft.title||'')+'"><textarea class="editor-body" id="editor-body" placeholder="지금 떠오른 생각, 잊고 싶지 않은 문장.\n편하게 적어보세요." aria-label="메모 내용">'+esc(draft.body||'')+'</textarea></div><div class="modal-footer editor-footer"><span class="editor-draft-status">'+(draft.body?'이전에 쓰던 생각을 가져왔어요.':'작성 중인 내용은 임시로 보관해요.')+'</span><button class="button accent" data-action="save-note">기억 남기기 '+icon('arrow-right')+'</button></div>','editor');setTimeout(()=>$('#editor-body')?.focus(),70);}
  function showQuick(){state.quickIndex=0;openLayer('<div class="quick-search-input">'+icon('search')+'<input id="quick-input" placeholder="어떤 기억을 찾고 있나요?" autocomplete="off" aria-label="빠른 검색"><kbd>ESC</kbd></div><div class="quick-results" id="quick-results"></div><div class="quick-search-footer"><span>↑ ↓ 이동 &nbsp; ↵ 열기</span><span>나만의 기억에서 찾기</span></div>','quick');renderQuick('');setTimeout(()=>$('#quick-input')?.focus(),50);}
  function renderQuick(query) {
    const target = $('#quick-results');
    if (!target) return;
    const list = matchRecords(active(),query).sort((a,b) => ((b.match?.score || 0)-(a.match?.score || 0)) ||
      (b.record.readAt || b.record.createdAt)-(a.record.readAt || a.record.createdAt)).slice(0,7);
    state.quickIndex = Math.min(state.quickIndex,Math.max(0,list.length-1));
    target.innerHTML = '<div class="quick-section-label">'+(query?'찾은 기억 '+list.length:'최근의 기억')+'</div>'+
      list.map(({record:d},i) => '<button class="quick-result '+(i===state.quickIndex?'selected':'')+'" data-open="'+esc(d.id)+'">'+
        fileIcon(d)+'<span><strong>'+highlight(d.title,query)+'</strong><small>'+esc(groupOf(d).name)+' · '+dateLabel(d.createdAt)+
        '</small></span></button>').join('')+(!list.length?'<div class="empty-state" style="padding:25px 15px"><p>아직 찾은 기록이 없어요.</p></div>':'');
  }
  function showSettings(outcome){const actual=state.records.filter(d=>!d.deletedAt);openLayer(modalHeader('설정')+'<div class="modal-body"><div class="settings-section"><h3>AI와 연결</h3><div id="ai-settings"><p role="status">ChatGPT 연결을 확인하고 있어요.</p></div><div class="setting-row"><span>ChatGPT 자동 정리</span><button type="button" class="toggle" role="switch" aria-label="ChatGPT 자동 정리" aria-checked="'+autoEnabled()+'" data-action="toggle-organization"></button></div><p class="settings-info">켜면 이후에 넣어 본문을 읽은 자료의 텍스트(최대 12,000자)와 카테고리 이름을 ChatGPT로 보냅니다. 원본은 PC에 보관합니다.</p></div><div class="settings-section"><h3>나만의 보관함</h3><div class="setting-row"><span>저장한 기록</span><strong>'+actual.length+'개</strong></div><div class="setting-row"><span>보관한 원본</span><strong>'+formatSize(state.records.reduce((s,d)=>s+(d.size||0),0))+'</strong></div><div class="setting-row"><span>저장 위치</span><strong>'+(DropStore.isPersistent()?'현재 브라우저':'현재 창 · 임시 저장')+'</strong></div><p class="settings-info">'+(DropStore.isPersistent()?'기록과 파일은 이 브라우저에 보관됩니다. 브라우저 데이터를 지우기 전에는 원본과 기록을 내보내 주세요.':'이 환경에서는 브라우저 보관을 사용할 수 없어요. 창을 닫기 전에 기록을 내보내 주세요.')+'</p></div><div class="settings-section"><h3>편하게 둘러보기</h3><div class="setting-row"><span>다크 모드</span><button type="button" class="toggle" role="switch" aria-checked="'+(document.documentElement.dataset.theme==='dark')+'" aria-label="다크 모드" data-action="toggle-theme"></button></div><div class="setting-row"><span>화면 전환 효과</span><button class="toggle" role="switch" aria-checked="'+!document.documentElement.classList.contains('reduce-motion')+'" aria-label="화면 전환 효과" data-action="toggle-motion"></button></div></div><div class="settings-section"><h3>기록을 안전하게</h3><div class="setting-row"><span>원본과 기록 함께 내보내기</span><button class="button" data-action="export">'+icon('download')+'내보내기</button></div><div class="setting-row"><span>내보낸 기록 다시 가져오기</span><button class="button" data-action="import-backup">'+icon('upload')+'가져오기</button></div><p class="settings-info">샘플 기록은 내보내기에 포함되지 않아요.</p></div></div>','settings');DropPlanUI.fillSettings($('#ai-settings'), outcome);}
  function showHelp(){openLayer(modalHeader('조금 더 편하게, dropmyinfo')+'<div class="modal-body"><p>파일, 링크, 메모를 그냥 여기에 남겨보세요. 기록을 찾을 때는 단어로 검색하거나 공간 안으로 들어가 둘러볼 수 있어요.</p>'+[['기록 빠르게 찾기','⌘ / Ctrl + K'],['새 메모 쓰기','N'],['메모·링크 저장','⌘ / Ctrl + Enter'],['문서 안에서 찾기','⌘ / Ctrl + F'],['창 닫기','Esc']].map(([a,b])=>'<div class="shortcut-row"><span>'+a+'</span><kbd>'+b+'</kbd></div>').join('')+'<div class="settings-section"><h3>어떤 파일을 읽을 수 있나요?</h3><p>PDF, 한글(HWP·HWPX), PowerPoint(PPT·PPTX), Word(DOC·DOCX), Excel(XLS·XLSX), TXT와 카카오톡 대화 내보내기를 읽을 수 있어요. Docker에서는 이미지 속 글자, 공개 웹 본문, 공개 Google 문서와 시트도 가져옵니다. 이미 올린 파일은 원문 탭에서 본문 다시 읽기를 사용할 수 있어요.</p><p class="settings-info">ChatGPT 요약은 설정에서 구독을 연결한 후 사용할 수 있어요. 파일은 한 번에 50개, 파일당 25MB까지 넣을 수 있어요.</p></div></div>','help');}
  function toggleTheme(button) {
    const root = document.documentElement;
    const dark = root.dataset.theme !== 'dark';
    root.dataset.theme = dark ? 'dark' : 'light';
    button.setAttribute('aria-checked', String(dark));
    $('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue('--bg').trim();
    try { localStorage.setItem('dmi.theme', root.dataset.theme); } catch {}
    state.map?.refreshStyles();
    state.map?.invalidate();
  }

  function toggleMenu(){if(!menu.hidden){hideMenu();return;}menu.innerHTML='<button class="menu-item" data-action="quick">'+icon('search')+'빠르게 찾기<kbd>⌘ K</kbd></button><button class="menu-item" data-action="new-note">'+icon('edit')+'메모 쓰기<kbd>N</kbd></button><div class="menu-separator"></div><button class="menu-item" data-action="samples">'+icon('cube')+'샘플 공간 둘러보기<small>26개 기록</small></button>'+(state.demo?'<button class="menu-item" data-action="leave-samples">'+icon('folder')+'내 기록으로 돌아가기</button>':'')+'<div class="menu-separator"></div><button class="menu-item" data-action="settings">'+icon('settings')+'설정</button><a class="menu-item" href="#trash">'+icon('trash')+'휴지통</a><button class="menu-item" data-action="help">'+icon('help')+'사용 방법과 단축키</button>';menu.hidden=false;$('.more-button').setAttribute('aria-expanded','true');}
  function hideMenu(){menu.hidden=true;$('.more-button').setAttribute('aria-expanded','false');}
  function downloadBlob(blob,name){const a=document.createElement('a'),url=URL.createObjectURL(blob);a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
  async function downloadRecord(value){const d=recordById(value);if(!d)return;const blob=d.demo?new Blob([d.body],{type:'text/markdown;charset=utf-8'}):await DropStore.asset(value);if(blob)downloadBlob(blob,d.demo?d.title+' (샘플).md':d.filename);else toast('원본을 찾지 못했어요. 보관 상태를 확인해주세요.','error');}
  async function exportRecords(){if(!state.records.length){toast('아직 내보낼 기록이 없어요.');return;}toast('원본과 기록을 모으고 있어요.');try{const files={'records.json':fflate.strToU8(JSON.stringify({format:'dropmyinfo',version:1,exportedAt:new Date().toISOString(),categories,records:state.records.map(record=>({...record,category:categoryId({...record,demo:false})}))},null,2))};let bytes=0;for(const d of state.records){const blob=await DropStore.asset(d.id);if(blob){bytes+=blob.size;if(bytes>180*1024*1024)throw new Error('이번 HTML의 내보내기는 180MB까지 지원합니다.');files['originals/'+d.id]=new Uint8Array(await blob.arrayBuffer());}}downloadBlob(new Blob([fflate.zipSync(files,{level:1})],{type:'application/zip'}),'dropmyinfo-'+new Date().toISOString().slice(0,10)+'.zip');toast('원본과 기록을 내보냈어요.');}catch(e){toast(e.message||'내보내지 못했어요.','error');}}
  function normalizeBackupRecord(d, importedCategories){
    if(!d||typeof d!=='object'||typeof d.id!=='string'||!/^[A-Za-z0-9-]{1,96}$/.test(d.id)||typeof d.title!=='string'||typeof d.body!=='string'||!Array.isArray(d.tags))return null;
    const text=(v,max=300000)=>typeof v==='string'?v.slice(0,max):'';
    const time=(v,fallback=0)=>Number.isFinite(v)&&Math.abs(v)<8640000000000000?v:fallback;
    let url=null;try{const u=new URL(d.url);if(['http:','https:'].includes(u.protocol))url=u.href;}catch{}
    const kind=Object.hasOwn(kindName,d.kind)?d.kind:'document';
    const category=importedCategories.get(d.category) || categoryId({category:d.category,demo:false});
    const studyRecord = {kind,body:text(d.body),studyMisses:d.studyMisses,studyHistory:d.studyHistory,studyQuizzes:d.studyQuizzes};
    const studyMisses = DropStudy.restoreMisses(studyRecord);
    const studyHistory = DropStudy.restoreHistory(studyRecord);
    const studyQuizzes = DropStudy.restoreQuizzes(studyRecord);
    return {id:d.id,title:text(d.title,180)||'이름 없는 기록',filename:text(d.filename,250)||'original',mime:text(d.mime,120)||'application/octet-stream',hash:text(d.hash,128),kind,category,categoryManual:d.categoryManual===true,tagsManual:d.tagsManual===true,topic:text(d.topic,150),cover:['brand','colors','note','link','photo','document'].includes(d.cover)?d.cover:'document',tags:d.tags.filter(t=>typeof t==='string').slice(0,12).map(t=>t.slice(0,100)),body:text(d.body),description:text(d.description,1000),summary:Array.isArray(d.summary)?d.summary.filter(t=>typeof t==='string').slice(0,6).map(t=>t.slice(0,3000)):[],summaryMethod:'extractive',url,sourceLabel:text(d.sourceLabel,250),status:d.body?'ready':'stored',warning:text(d.warning,1000),partial:!!d.partial,table:Array.isArray(d.table)?d.table.filter(Array.isArray).slice(0,101).map(row=>row.slice(0,100).map(c=>String(c??'').slice(0,5000))):null,createdAt:time(d.createdAt,Date.now()),updatedAt:time(d.updatedAt,Date.now()),readAt:time(d.readAt),deletedAt:d.deletedAt?time(d.deletedAt)||null:null,notes:text(d.notes),starred:!!d.starred,demo:false,...restoreWorkflow(d),...(studyMisses.length?{studyMisses}:{}),...(studyHistory.length?{studyHistory}:{}),...(studyQuizzes.length?{studyQuizzes}:{})};
  }
  async function importBackup(file){if(!file)return;try{if(file.size>180*1024*1024)throw new Error('180MB 이하의 백업 파일을 선택해주세요.');let total=0;const files=fflate.unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:f=>{total+=f.originalSize;if(total>200*1024*1024)throw new Error('백업 파일의 크기가 너무 커요.');return f.name==='records.json'||/^originals\/[A-Za-z0-9-]+$/.test(f.name);}});if(!files['records.json'])throw new Error('dropmyinfo 백업 파일을 선택해주세요.');const data=JSON.parse(fflate.strFromU8(files['records.json']));if(data.format!=='dropmyinfo'||data.version!==1||!Array.isArray(data.records)||data.records.length>2000)throw new Error('지원하는 백업 형식이 아니에요.');const importedCategories=await mergeBackupCategories(data.categories);let n=0;for(const d of data.records){const valid=normalizeBackupRecord(d,importedCategories);if(!valid||state.records.some(r=>r.id===valid.id))continue;const original=files['originals/'+valid.id];if(!original)continue;valid.size=original.length;await DropStore.put(valid,new Blob([original],{type:valid.mime}));state.records.push(valid);n++;}state.demo=false;refreshDataView();toast(n+'개의 기억을 다시 가져왔어요.');}catch(e){toast(e.message||'백업을 가져오지 못했어요.','error');}$('#backup-input').value='';}
  async function onAction(action,el){
    if(action!=='more')hideMenu();
    switch(action){
      case'more':toggleMenu();break;
      case'navigate':navigate(el.dataset.view);break;
      case'pick-files':$('#file-input').click();break;
      case'new-note':showEditor();break;
      case'save-note':{const text=$('#editor-body')?.value||'',title=$('#editor-title')?.value||'';const d=await saveText(text,title);if(d){localStorage.removeItem('dmi.draft');closeLayer(true);openRecord(d.id);}break;}
      case'close-overlay':closeLayer();break;
      case'quick':showQuick();break;
      case'settings':showSettings(loginOutcome);loginOutcome=undefined;break;
      case'toggle-organization':toggleAutoOrganization(el);break;
      case'recover-organization':await recoverOrganization(el.dataset.id);break;
      case'retry-read':await retryRead(el.dataset.id);break;
      case'retry-link':await retryLink(el.dataset.id);break;
      case'show-link-media':showLinkMedia(el.dataset.id);break;
      case'confirm-auto-organization':
        if(state.modal==='auto-organization' && saveAutoPreference(true)){
          closeLayer(true);refreshDataView();await recoverOrganization(el.dataset.id);
        }
        break;
      case'resume-organization':runOrganizer({resume:true});break;
      case'watch-search':watchSearch();break;
      case'clear-watch':saveWatches(watches.filter(watch => watch.id !== el.dataset.id));break;
      case'open-workflow':await openRecord(el.dataset.id,{tab:el.dataset.tab || 'workflow'});break;
      case'ask-record':
        if ($('#detail-answer-panel:not([hidden])',overlay)) setDetailPanel(null);
        else await showDocumentAnswer(answerSession?.ids.includes(el.dataset.id) ? undefined : [recordById(el.dataset.id)]);
        break;
      case'close-answer-panel':setDetailPanel(null);$('.answer-link',overlay)?.focus({preventScroll:true});break;
      case'send-answer':await sendAnswer(answerSession);break;
      case'save-answer':await saveAnswerNote(Number(el.dataset.turn));break;
      case'answer-proof':await openAnswerProof(Number(el.dataset.turn),Number(el.dataset.citation));break;
      case'evidence-space':openEvidenceSpace(el.dataset.id);break;
      case'leave-evidence-space':evidenceFocus=null;renderView(false);break;
      case'open-proof':{
        if (!state.records.some(record => record.id === el.dataset.id && !record.deletedAt)) break;
        await openRecord(el.dataset.id,{ page:Number(el.dataset.page),quote:el.dataset.quote || '' });
        if (!state.sourcePage) $('.detail-body mark',overlay)?.scrollIntoView({block:'center'});
        break;
      }
      case'link-version':case'unlink-version':case'link-source':case'unlink-source':case'review-complete':case'clear-decision':
        await updateWorkflow(action,el);break;
      case'batch-toggle':
        recordSelection = recordSelection ? null : { ids:new Set(), trash:state.scope==='trash' };
        refreshDataView();
        $('[data-action="batch-toggle"]')?.focus();
        break;
      case'batch-edit':showBatchEdit();break;
      case'batch-select-all':toggleAllResults();break;
      case'batch-trash':showBatchTrash();break;
      case'batch-permanent-delete':showBatchPermanentDelete();break;
      case'batch-restore':await restoreBatch(el);break;
      case'help':showHelp();break;
      case'samples':stopSemanticSearch();state.demo=true;state.query='';state.kind='all';state.category='all';state.scope='all';localStorage.setItem('dmi.demo','1');if(state.view==='space')renderView();else navigate('find');toast('샘플 기록으로 먼저 둘러보세요.');break;
      case'leave-samples':state.demo=false;localStorage.removeItem('dmi.demo');state.query='';state.category='all';state.kind='all';state.scope='all';renderView();break;
      case'kind':state.kind=el.dataset.kind;state.limit=18;refreshDataView();break;
      case'category':{
        const selected = el.dataset.category;
        state.category = state.category === selected ? 'all' : selected;
        state.scope = 'all';
        state.limit = 18;
        refreshDataView();
        $$('[data-action="category"]',main).find(button => button.dataset.category === selected)?.focus({preventScroll:true});
        break;
      }
      case'scope':state.scope=el.dataset.scope;state.category='all';state.limit=18;refreshDataView();break;
      case'layout':state.layout=el.dataset.layout;localStorage.setItem('dmi.layout',state.layout);refreshDataView();break;
      case'load-more':state.limit+=18;refreshDataView();break;
      case'frequent-search':
        pendingSearch = false;
        state.query = el.dataset.query;
        stopSemanticSearch();
        state.category = state.kind = 'all';
        $('#find-input').value = state.query;
        $('.clear-search').hidden = false;
        state.limit = 18;
        refreshDataView();
        rememberSearch(state.query);
        renderFrequentSearches();
        $('#find-input').focus();
        break;
      case'manage-categories':if(!state.demo)showCategoryManager();break;
      case'rename-category':showCategoryManager(el.dataset.id);break;
      case'request-category-delete':showCategoryDeletion(el.dataset.id);break;
      case'confirm-category-delete':await deleteCategory(el);break;
      case'clear-query':pendingSearch=false;state.query='';stopSemanticSearch();if($('#find-input'))$('#find-input').value='';renderResults();$('.clear-search')?.setAttribute('hidden','');break;
      case'clear-filters':state.query='';stopSemanticSearch();state.category='all';state.kind='all';state.scope='all';renderView(false);break;
      case'pin':{const d=recordById(el.dataset.id);if(!d)break;const changed=await updateRecord(d.id,{starred:!d.starred});refreshDataView();if(state.detail===d.id&&changed){el.classList.toggle('active',changed.starred);el.setAttribute('aria-pressed',String(changed.starred));if(el.classList.contains('card-pin'))el.classList.toggle('is-pinned',changed.starred);}break;}
      case'trash':{const value=el.dataset.id;await updateRecord(value,{deletedAt:Date.now()});closeLayer();refreshDataView();toast('기록을 휴지통으로 옮겼어요.','success',async()=>{await updateRecord(value,{deletedAt:null});refreshDataView();});break;}
      case'restore':await updateRecord(el.dataset.id,{deletedAt:null});closeLayer();refreshDataView();toast('다시 보관함으로 가져왔어요.');break;
      case'request-delete':showDeleteConfirmation(el.dataset.id);break;
      case'cancel-delete':await openRecord(el.dataset.id);break;
      case'confirm-delete':await confirmPermanentDelete(el);break;
      case'toggle-detail-notes':toggleDetailNotes();break;
      case'detail-tab':if(state.tab!==el.dataset.tab){state.tab=el.dataset.tab;renderDetailBody();}break;
      case'source-jump':state.tab='original';await renderDetailBody();$('.drawer-content')?.scrollTo({top:0,behavior:'smooth'});break;
      case'download':await downloadRecord(el.dataset.id);break;
      case'edit-tags':{const d=recordById(el.dataset.id);openLayer(modalHeader('함께 묶어둘 말')+'<div class="modal-body"><p>쉼표로 나눠 적어주세요. 이 말들도 다음 검색에 함께 쓰여요.</p><input class="text-input" id="tags-input" aria-label="태그" value="'+esc(d.tags.join(', '))+'"></div><div class="modal-footer"><button class="button primary" data-action="save-tags" data-id="'+esc(d.id)+'">저장</button></div>','tags');setTimeout(()=>$('#tags-input')?.focus(),50);break;}
      case'save-tags':{const tags=($('#tags-input')?.value||'').split(',').map(v=>v.trim()).filter(Boolean).slice(0,12);await updateRecord(el.dataset.id,{tags,tagsManual:true});openRecord(el.dataset.id);refreshDataView();break;}
      case'save-collection':openLayer(modalHeader('이 검색을 모아두기')+'<div class="modal-body"><p>새로 넣는 기록도 같은 검색 조건에 맞으면 함께 모여요.</p><label class="field-label" for="collection-name">모음 이름</label><input class="text-input" id="collection-name" value="'+esc(state.query)+'"><p class="settings-info">검색어: '+esc(state.query)+'</p></div><div class="modal-footer"><button class="button primary" data-action="confirm-collection">모아두기</button></div>','collection');break;
      case'confirm-collection':{const name=$('#collection-name').value.trim();if(!name)return;state.collections.push({id:id(),name,query:state.query,kind:state.kind,category:state.category});localStorage.setItem('dmi.collections',JSON.stringify(state.collections));closeLayer();toast('기록에서 이 모음을 다시 찾을 수 있어요.');break;}
      case'collection':{const c=state.collections.find(v=>v.id===el.dataset.id);if(c){state.query=c.query;state.kind=c.kind;state.category=c.category;navigate('find');}break;}
      case'toggle-motion':{const checked=el.getAttribute('aria-checked')==='true';el.setAttribute('aria-checked',String(!checked));document.documentElement.classList.toggle('reduce-motion',checked);localStorage.setItem('dmi.reduceMotion',String(checked));break;}
      case'toggle-theme':toggleTheme(el);break;
      case'export':await exportRecords();break;
      case'import-backup':$('#backup-input').click();break;
      case'space-home':state.map?.home();break;
      case'space-enter':state.map?.enter(el.dataset.category);break;
      case'space-zoom':state.map?.zoom(Number(el.dataset.step));break;
      case'space-mode':state.map?.setMode(el.dataset.mode);$$('[data-action="space-mode"]').forEach(b=>{b.classList.toggle('active',b===el);b.setAttribute('aria-pressed',String(b===el));});break;
      case'space-fallback':state.category=el.dataset.category;navigate('find');break;
    }
  }
  document.addEventListener('click',e=>{const action=e.target.closest('[data-action]');if(action){e.preventDefault();onAction(action.dataset.action,action).catch(()=>toast('잠시 다시 시도해주세요.','error'));return;}const open=e.target.closest('[data-open]');if(open){e.preventDefault();openRecord(open.dataset.open,{page:Number(open.dataset.page)});return;}if(!e.target.closest('#app-menu') || e.target.closest('#app-menu a'))hideMenu();});
  document.addEventListener('submit',async e=>{if(e.target.id==='decision-form'){e.preventDefault();await saveDecision(e.target);return;}if(e.target.id==='find-form'){e.preventDefault();finishSearch();renderFrequentSearches();await runSemanticSearch();return;}if(e.target.hasAttribute('data-category-form')){e.preventDefault();await saveCategory(e.target);return;}if(e.target.id==='capture-form')await submitCapture(e)});
  document.addEventListener('input',e=>{const el=e.target;if(el.id==='capture-input'){el.style.height='auto';el.style.height=Math.min(180,el.scrollHeight)+'px';$('.round-submit').disabled=!el.value.trim();}if(el.id==='find-input'){pendingSearch=true;state.query=el.value;stopSemanticSearch();state.limit=18;renderResults();$('.clear-search').hidden=!state.query;}if(el.id==='space-search'){state.query=el.value;state.map?.search(el.value);}if(el.id==='quick-input'){state.quickIndex=0;renderQuick(el.value);}if(el.id==='editor-title'||el.id==='editor-body'){clearTimeout(draftTimer);draftTimer=setTimeout(()=>{if($('#editor-body')){localStorage.setItem('dmi.draft',JSON.stringify({title:$('#editor-title').value,body:$('#editor-body').value}));$('.editor-draft-status').textContent='임시로 보관했어요.';}},300);}});
  document.addEventListener('change',e=>{
    const input = e.target;
    if (input.hasAttribute('data-selection-id')) updateRecordSelection(input);
    if (input.id==='detail-category') saveRecordCategory(input);
    if (input.id==='file-input') {
      const files = [...input.files];
      input.value = '';
      queueFiles(files);
    }
    if (input.id==='backup-input') importBackup(input.files[0]);
    if (input.id==='sort-select') {state.sort=input.value;refreshDataView();}
  });
  document.addEventListener('focusin',e=>{if(e.target.id==='find-input')renderFrequentSearches();});
  document.addEventListener('focusout',async e=>{if(e.target.id==='find-input'&&!e.relatedTarget?.closest('#frequent-searches, .clear-search'))finishSearch();if(e.target.dataset.titleId){const d=recordById(e.target.dataset.titleId);const title=e.target.textContent.trim().slice(0,180);if(title&&title!==d.title){await updateRecord(d.id,{title});refreshDataView();}else if(!title)e.target.textContent=d.title;}});
  document.addEventListener('keydown',e=>{if(e.isComposing||e.keyCode===229)return;const editable=e.target.matches('input,textarea,[contenteditable]');if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();showQuick();return;}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'&&state.modal==='detail'){e.preventDefault();if(state.tab==='original'){detailFind?.focus();}else{state.tab='original';renderDetailBody().then(()=>detailFind?.focus());}return;}if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){if(state.modal==='editor'){e.preventDefault();onAction('save-note',{});}else if(e.target.id==='capture-input'){e.preventDefault();$('#capture-form').requestSubmit();}return;}if(e.key==='Escape'){if(state.modal)closeLayer();else hideMenu();return;}if(state.modal==='quick'&&['ArrowDown','ArrowUp','Enter'].includes(e.key)){e.preventDefault();const matches=$$('.quick-result',overlay);if(e.key==='Enter'){if(matches[state.quickIndex])openRecord(matches[state.quickIndex].dataset.open);}else{state.quickIndex=(state.quickIndex+(e.key==='ArrowDown'?1:-1)+Math.max(1,matches.length))%Math.max(1,matches.length);matches.forEach((b,i)=>b.classList.toggle('selected',i===state.quickIndex));matches[state.quickIndex]?.scrollIntoView({block:'nearest'});}return;}if(state.modal&&e.key==='Tab'){const nodes=$$('button,a,input,textarea,select,[contenteditable]',overlay).filter(el=>!el.disabled&&el.getClientRects().length);if(nodes.length){const first=nodes[0],last=nodes[nodes.length-1];if(e.shiftKey&&(document.activeElement===first||!overlay.contains(document.activeElement))){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}return;}if(!editable&&!state.modal&&!e.ctrlKey&&!e.metaKey){if(e.key.toLowerCase()==='n'){e.preventDefault();showEditor();}if(e.key==='/'){e.preventDefault();showQuick();}if((e.key==='Enter'||e.key===' ')&&e.target.dataset.open){e.preventDefault();openRecord(e.target.dataset.open,{page:Number(e.target.dataset.page)});}}if(e.target.dataset.titleId&&e.key==='Enter'){e.preventDefault();e.target.blur();}});
  window.addEventListener('hashchange',onRoute);
  window.addEventListener('drop-plan-verified',() => runOrganizer());
  window.addEventListener('pageshow',event => {
    if (!event.persisted) return;
    resetStartupRoute();
    if (state.modal) closeLayer(true);
    hideMenu();
    onRoute();
  });
  window.addEventListener('dragenter',e=>{if(e.dataTransfer?.types.includes('Files')){e.preventDefault();dragDepth++;$('#global-drop').hidden=false;}});window.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect='copy';}});window.addEventListener('dragleave',()=>{dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)$('#global-drop').hidden=true;});window.addEventListener('drop',e=>{e.preventDefault();dragDepth=0;$('#global-drop').hidden=true;if(e.dataTransfer?.files.length)queueFiles([...e.dataTransfer.files]);});
  document.addEventListener('paste',e=>{if(e.clipboardData?.files.length){e.preventDefault();queueFiles([...e.clipboardData.files]);}});
  window.addEventListener('beforeunload',()=>{for(const url of urls.values())URL.revokeObjectURL(url);});

  function recoverInterruptedRead(record) {
    const recover = () => updateRecord(record.id,current=>current.status==='reading' && current.readAttempt===record.readAttempt ? {
      status:'stored',warning:'이전에 내용 읽기가 중단됐어요. 원본은 보관하고 있습니다.',
    } : null);
    if (!record.url || !navigator.locks) return recover();
    return navigator.locks.request(linkReadLock(record.id),{ifAvailable:true},lock=>lock ? recover() : null);
  }

  async function init(){try{state.layout=localStorage.getItem('dmi.layout')||'grid';state.collections=JSON.parse(localStorage.getItem('dmi.collections')||'[]');state.demo=localStorage.getItem('dmi.demo')==='1';document.documentElement.classList.toggle('reduce-motion',localStorage.getItem('dmi.reduceMotion')==='true');}catch{}searchHistory=loadSearchHistory();watches=loadWatches();const persistent=await DropStore.open();try{[state.records,categories]=await Promise.all([DropStore.all(),DropStore.getCategories()]);}catch{state.records=[];toast('기록을 불러오지 못했어요. 새로고침 후 다시 확인해주세요.','error');}
    const interrupted = state.records.filter(record => record.status === 'reading');
    await Promise.all(interrupted.map(recoverInterruptedRead)).catch(() => toast('중단된 본문 읽기 상태를 복구하지 못했어요.','error'));
    paintIcons();onRoute();runOrganizer();
    const url = new URL(location.href);
    if (url.searchParams.has('ai') || url.searchParams.get('settings') === 'ai') {
      loginOutcome = url.searchParams.get('ai') || undefined;
      url.searchParams.delete('ai');
      url.searchParams.delete('settings');
      history.replaceState(null, '', url.href);
      if (loginOutcome === 'signed_in') toast('ChatGPT 로그인 완료. 더보기 → 설정에서 연결 상태를 확인하세요.');
      else if (loginOutcome) toast('ChatGPT 로그인 결과를 더보기 → 설정에서 확인하세요.','error');
    }
    if(!persistent)toast('이 환경은 임시 보관으로 동작해요. 창을 닫기 전에 내보내 주세요.','error');}
  window.DropApp={state,navigate,openRecord,refresh:refreshDataView};
  resetStartupRoute();
  init();
})();
