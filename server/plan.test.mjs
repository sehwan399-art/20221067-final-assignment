import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { PlanSession, PlanError } from './plan.mjs';
import { ChatGPTPlanProvider, readResponse } from './provider.mjs';
import { planServer } from './http.mjs';

function fixture(scope = 'chatgpt.tokens.use.direct resource.invoke') {
  let saved = { hostId: 'urn:uuid:example' };
  const calls = [];
  const provider = {
    async exchange({ nonce, verifier, code, clientId }) {
      calls.push({ nonce, verifier, code, clientId });
      return {
        subject: 'account', scope, accessToken: 'fake-access', refreshToken: 'fake-refresh',
        expiresAt: Date.now() + 3600_000,
      };
    },
    async models() { return ['test-model']; },
    async generate(token, model, text, purpose) { calls.push({ token, model, text, purpose }); return '테스트 결과'; },
    async revoke() { return true; },
  };
  const store = { async read() { return saved; }, async write(v) { saved = v; } };
  return { plan: new PlanSession({ store, provider, callback: 'http://127.0.0.1:1456/auth/callback' }), calls, provider };
}

async function signIn(plan) {
  const { authorize, owner } = await plan.start('');
  const url = new URL(authorize);
  const params = new URLSearchParams({ state:url.searchParams.get('state'), code:'example-code', client_id:'issued-client' });
  return { owner, url, params };
}

test('only a matching one-time callback creates an authorized session', async () => {
  const { plan, calls } = fixture();
  const { owner, url, params } = await signIn(plan);
  assert.equal(url.origin, 'https://auth.openai.com');
  assert.equal(url.searchParams.get('client_id'), 'dynamic_agent_client');
  await assert.rejects(plan.complete(new URLSearchParams({ state:'different' })), { code:'invalid_state' });
  assert.equal(calls.length, 0);
  await plan.complete(params);
  assert.equal(calls[0].clientId, 'issued-client');
  assert.equal(createHash('sha256').update(calls[0].verifier).digest('base64url'), url.searchParams.get('code_challenge'));
  assert.equal(calls[0].nonce, url.searchParams.get('nonce'));
  assert.equal((await plan.status(owner)).state, 'unverified');
  assert.equal((await plan.status('someone-else')).state, 'disconnected');
  await assert.rejects(plan.complete(params), { code:'invalid_state' });
});

test('the originating Drop window can see a login attempt and its outcome', async () => {
  const { plan } = fixture();
  const { owner, params } = await signIn(plan);
  assert.deepEqual(await plan.status(owner), { state:'awaiting_login' });
  assert.deepEqual(await plan.status('someone-else'), { state:'disconnected' });
  params.set('error', 'access_denied');
  await assert.rejects(plan.complete(params), { code:'declined' });
  assert.equal((await plan.status(owner)).error, 'declined');
  assert.equal((await plan.status('someone-else')).error, undefined);
});

test('plan permission and an explicit usage confirmation precede any inference', async () => {
  for (const scope of ['', 'chatgpt.tokens.use.direct resource.invoke']) {
    const { plan, calls } = fixture(scope);
    const { owner, params } = await signIn(plan);
    await plan.complete(params);
    await assert.rejects(plan.verify(owner, false));
    if (!scope) await assert.rejects(plan.verify(owner, true), { code:'permission_required' });
    assert.equal(calls.length, 1);
  }
});

test('summary requires completed inference, and a plan limit pauses further summaries', async () => {
  const { plan, calls, provider } = fixture();
  const { owner, params } = await signIn(plan);
  await plan.complete(params);
  await assert.rejects(plan.summarize(owner, 'local text'), { code:'unverified' });
  await plan.verify(owner, true);
  assert.equal((await plan.status(owner)).state, 'ready');
  assert.equal(await plan.summarize(owner, 'local text'), '테스트 결과');
  provider.generate = async () => { calls.push('limit'); throw new PlanError('limited'); };
  await assert.rejects(plan.summarize(owner, 'local text'), { code:'limited' });
  await assert.rejects(plan.summarize(owner, 'local text'), { code:'limited' });
  assert.equal(calls.filter(c => c === 'limit').length, 1);
});

test('batch summary sends one ordered request using the verified plan', async () => {
  const { plan, calls, provider } = fixture();
  const { owner, params } = await signIn(plan);
  await plan.complete(params);
  const bodies = ['결정한 내용', '다른 회의에서 확인한 내용'];
  await assert.rejects(plan.summarizeBatch(owner, bodies), { code:'unverified' });
  await plan.verify(owner, true);
  const before = calls.length;
  assert.equal(await plan.summarizeBatch(owner, bodies), '테스트 결과');
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).purpose, 'batch_summary');
  assert.deepEqual(JSON.parse(calls.at(-1).text), [
    { source:1, text:bodies[0] }, { source:2, text:bodies[1] },
  ]);
  provider.generate = async () => { throw new PlanError('limited'); };
  await assert.rejects(plan.summarizeBatch(owner, bodies), { code:'limited' });
  await assert.rejects(plan.summarize(owner, 'memo'), { code:'limited' });
});

test('batch summary rejects unsupported counts, empty content and oversized requests', async () => {
  const { plan, calls } = fixture();
  const { owner, params } = await signIn(plan);
  await plan.complete(params);
  await plan.verify(owner, true);
  const before = calls.length;
  for (const bodies of [[], ['a'], Array(9).fill('note'), ['one', ' '], ['one', null],
    ['가'.repeat(12000), '나']]) {
    await assert.rejects(plan.summarizeBatch(owner, bodies), { code:'invalid_batch' });
  }
  assert.equal(calls.length, before);
});

test('disconnect stops inference and allows the issued client to be reused', async () => {
  const { plan } = fixture();
  const { owner, params } = await signIn(plan);
  await plan.complete(params);
  await plan.verify(owner, true);
  assert.equal(await plan.disconnect(owner), true);
  await assert.rejects(plan.summarize(owner, 'text'), { code:'disconnected' });
  const next = await plan.start(owner);
  assert.equal(new URL(next.authorize).searchParams.get('client_id'), 'issued-client');
});

test('automatic organization requires consent and a verified plan, and returns only grounded evidence and an allowed category', async () => {
  const { plan, calls, provider } = fixture();
  const { owner, params } = await signIn(plan);
  await plan.complete(params);
  const input = { consent:true, text:'회의 장소는 시청입니다.', categories:[{ id:'work', name:'업무' }] };
  await assert.rejects(plan.organize(owner, input), { code:'unverified' });
  await plan.verify(owner, true);
  await assert.rejects(plan.organize(owner, { ...input, consent:false }), { code:'automatic_consent_required' });
  const before = calls.length;
  let category = 'work';
  provider.generate = async (_token, _model, payload, purpose) => {
    calls.push({ payload,purpose });
    return JSON.stringify({ summary:'회의 장소는 시청입니다.', category, tags:['회의'], evidence:['회의 장소는 시청입니다.','입력에 없는 문장'] });
  };
  assert.deepEqual(await plan.organize(owner,input), { summary:'회의 장소는 시청입니다.', category:'work', tags:['회의'], evidence:['회의 장소는 시청입니다.'] });
  assert.equal(calls.length,before+1);
  assert.equal(calls.at(-1).purpose,'organize');
  assert.deepEqual(JSON.parse(calls.at(-1).payload), { text:input.text, categories:input.categories });
  category = 'invented';
  assert.equal((await plan.organize(owner,input)).category, null);
  provider.generate = async () => 'invalid reply';
  await assert.rejects(plan.organize(owner,input), { code:'invalid_organization' });
});

test('document answers require a confirmed preview and validate quotes against their own sources', async () => {
  const { plan,calls,provider } = fixture();
  const { owner,params } = await signIn(plan);
  await plan.complete(params);
  const input = { consent:true,question:'언제 어디에서 만나요?',sources:[
    { title:'장소 안내',text:'장소는 시청입니다.' },{ title:'일정 안내',text:'모임은 화요일입니다.' },
  ] };
  await assert.rejects(async () => plan.answer(owner,input),{code:'unverified'});
  await plan.verify(owner,true);
  const before = calls.length;
  await assert.rejects(plan.answer(owner,{...input,consent:false}),{code:'answer_consent_required'});
  await assert.rejects(plan.answer(owner,{...input,sources:[{title:'자료',text:'긴'.repeat(1201)}]}),{code:'invalid_answer_request'});
  assert.equal(calls.length,before);

  provider.generate = async (_token,_model,text,purpose) => {
    calls.push({text,purpose});
    return JSON.stringify({ answer:'화요일에 시청에서 만나요.',insufficient:false,
      citations:[{source:1,quote:'장소는 시청입니다.'},{source:2,quote:'모임은 화요일입니다.'}] });
  };
  assert.deepEqual(await plan.answer(owner,input), { answer:'화요일에 시청에서 만나요.',insufficient:false,
    citations:[{source:1,quote:'장소는 시청입니다.'},{source:2,quote:'모임은 화요일입니다.'}] });
  assert.equal(calls.at(-1).purpose,'document_answer');
  assert.deepEqual(JSON.parse(calls.at(-1).text).sources,[{source:1,...input.sources[0]},{source:2,...input.sources[1]}]);
  provider.generate = async () => JSON.stringify({answer:'가짜 근거',insufficient:false,citations:[{source:1,quote:'모임은 화요일입니다.'}]});
  await assert.rejects(plan.answer(owner,input),{code:'invalid_answer'});
  provider.generate = async () => JSON.stringify({insufficient:true,answer:'허용되지 않는 추측',citations:[]});
  assert.deepEqual(await plan.answer(owner,input),{answer:'선택한 자료의 발췌에서 답을 확인하지 못했어요.',insufficient:true,citations:[]});
  provider.generate = async () => { throw new PlanError('limited'); };
  await assert.rejects(plan.answer(owner,input),{code:'limited'});
  assert.equal((await plan.status(owner)).state,'limited');
});

test('only a completed SSE stream can publish generated text', async () => {
  const delta = 'data: {"type":"response.output_text.delta","delta":"결과"}\r\n\r\n';
  const done = 'data: {"type":"response.completed","response":{"status":"completed"}}\n\n';
  assert.equal(await readResponse(new Response(delta + done)), '결과');
  await assert.rejects(readResponse(new Response(delta)), { code:'incomplete' });
  const failed = 'data: {"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}}\n\n';
  await assert.rejects(readResponse(new Response(delta + failed)), { code:'limited' });
});

test('a completed stream uses the final response text even without delta events or a trailing blank line', async () => {
  const complete = {type:'response.completed',response:{status:'completed',output:[
    {type:'reasoning',summary:[{text:'internal'}]},
    {type:'message',content:[{type:'output_text',text:'완료된 문항'}]},
  ]}};
  assert.equal(await readResponse(new Response('data: '+JSON.stringify(complete))),'완료된 문항');
});

test('stream metadata can exceed the old byte limit without dropping a short completed result', async () => {
  const metadata = 'data: '+JSON.stringify({type:'response.reasoning_summary_text.delta',delta:'x'.repeat(1024)})+'\n\n';
  const completed = 'data: {"type":"response.completed","response":{"status":"completed"}}\n\n';
  const delta = 'data: {"type":"response.output_text.delta","delta":"문항"}\n\n';
  assert.equal(await readResponse(new Response(metadata.repeat(600)+delta+completed)),'문항');
  const interrupted = 'data: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}\n\n';
  await assert.rejects(readResponse(new Response(delta+interrupted)),{code:'incomplete',stream:'max_output_tokens'});
});

test('study quizzes require consent, verify source quotes and reject repeat questions during review', async () => {
  const {plan,provider,calls} = fixture();
  const {owner,params} = await signIn(plan);
  await plan.complete(params);
  const text = '간격 효과는 시간을 두고 복습할 때 장기 기억에 도움이 된다.';
  const input = {mode:'quiz',consent:true,excerpts:[{title:'인지심리 강의',role:'material',text}]};
  await assert.rejects(async () => plan.study(owner,input), {code:'unverified'});
  await plan.verify(owner,true);
  await assert.rejects(async () => plan.study(owner,{...input,consent:false}), {code:'study_consent_required'});
  await assert.rejects(async () => plan.study(owner,{...input,excerpts:[...input.excerpts,
    {title:'다른 강의',role:'material',text:'선택하지 않은 자료입니다.'}]}), {code:'invalid_study_request'});
  const item = {topic:'간격 효과',prompt:'장기 기억에 도움이 되는 복습 방법은?',choices:['한꺼번에 복습','시간을 두고 복습','복습 생략','자료 정렬'],
    answer:1,explanation:'시간을 두고 복습하면 장기 기억에 도움이 됩니다.',proof:{source:1,quote:text}};
  const additional = Array.from({length:9},(_entry,index) => ({...item,topic:'개념 번호 '+index,
    prompt:'개념 '+index+'의 사례에 적용할 원리는?',proof:{source:2,quote:'근거 '+index+'를 확인한다.'}}));
  const full = {...input,excerpts:[...input.excerpts,
    {title:input.excerpts[0].title,role:'material',text:additional.map(entry=>entry.proof.quote).join('\n')}]};
  const batch = [item,...additional];
  let response = {items:batch};
  provider.generate = async (_token,_model,data,purpose) => {
    calls.push({data,purpose});
    return JSON.stringify(response);
  };
  assert.deepEqual(await plan.study(owner,full),{items:batch});
  assert.equal(calls.at(-1).purpose,'study_quiz');
  assert.equal(JSON.parse(calls.at(-1).data).count,10);
  assert.deepEqual(JSON.parse(calls.at(-1).data).excerpts[0],{source:1,...input.excerpts[0]});
  assert.deepEqual(await plan.study(owner,{...full,usedTopics:['간격-효과']}),{items:additional});
  assert.deepEqual(JSON.parse(calls.at(-1).data).usedTopics,['간격-효과']);
  for (const change of [{topic:'개념번호 0'}, {proof:additional[0].proof},{proof:{source:1,quote:'출처에 없는 답'}}]) {
    response = {items:[{...item,...change},...additional]};
    const result = await plan.study(owner,full);
    assert.equal(result.items.length,9);
    assert.ok(result.items.every(entry=>entry.proof.quote!=='출처에 없는 답'));
  }
  response = {items:[item]};
  assert.deepEqual(await plan.study(owner,full),{items:[item]});
  assert.deepEqual(await plan.study(owner,{...full,count:1}),{items:[item]});
  assert.equal(JSON.parse(calls.at(-1).data).count,1);
  await assert.rejects(plan.study(owner,{...full,count:11}),{code:'invalid_study_request'});
  response = {insufficient:true,items:[]};
  assert.deepEqual(await plan.study(owner,full),{items:[]});
  const review = {topic:item.topic,previous:item.prompt};
  response = {items:[item]};
  await assert.rejects(plan.study(owner,{...input,review}),{code:'invalid_study_result'});
  const reviewItem = {...item,prompt:'태민이 장기 기억을 높이려면 복습 시간을 어떻게 정해야 할까요?'};
  response = {items:[reviewItem]};
  assert.equal((await plan.study(owner,{...input,review})).items[0].prompt,reviewItem.prompt);
});

test('study no longer accepts assignment requests', async () => {
  const {plan,calls} = fixture();
  const {owner,params} = await signIn(plan);
  await plan.complete(params);
  await plan.verify(owner,true);
  const previously = calls.length;
  await assert.rejects(plan.study(owner,{mode:'assignment',consent:true,excerpts:[
    {title:'안내문',role:'brief',text:'사례 2개 이상 포함'}, {title:'초안',role:'draft',text:'학습 일지'},
  ]}),{code:'invalid_study_request'});
  assert.equal(calls.length,previously);
});

test('study surveys inspect later source blocks and only return verified candidate quotes', async () => {
  const {plan,provider,calls} = fixture();
  const {owner,params} = await signIn(plan);
  await plan.complete(params);
  await plan.verify(owner,true);
  const text = '마지막 슬라이드에서\n확인할 근거입니다.';
  const excerpts = Array.from({length:24},(_value,index) => ({title:'긴 자료',role:'material',section:3,
    text:index===23 ? text : '구간의 앞부분입니다.'}));
  const request = {mode:'survey',consent:true,excerpts,usedTopics:['이미 출제한 개념']};
  const item = {topic:'마지막 개념',source:24,quote:text};
  let response = {items:[item]};
  provider.generate = async (_token,_model,data,purpose) => {
    calls.push({data,purpose});
    return JSON.stringify(response);
  };
  assert.deepEqual(await plan.study(owner,request),{items:[item]});
  assert.equal(calls.at(-1).purpose,'study_survey');
  assert.equal(JSON.parse(calls.at(-1).data).excerpts.at(-1).section,3);
  provider.generate = async () => '확인한 항목입니다.\n```json\n'+JSON.stringify({items:[item]})+'\n```';
  assert.deepEqual(await plan.study(owner,request),{items:[item]});
  provider.generate = async () => JSON.stringify(response);
  response = {items:[{...item,source:1,quote:'마지막 슬라이드에서 확인할 근거입니다.'},
    {topic:'잘못 연결된 개념',source:1,quote:'본문에 없는 근거입니다.'}]};
  assert.deepEqual(await plan.study(owner,request),{items:[item]});
  response = {items:[{...item,source:99,quote:'구간의 앞부분입니다.'}]};
  assert.deepEqual(await plan.study(owner,request),{items:[]});
  response = {items:[]};
  assert.deepEqual(await plan.study(owner,request),{items:[]});
});

test('document inference separates the developer instructions from document data', async () => {
  const input = JSON.stringify({ question:'어디인가요?', sources:[{ source:1, text:'시청에서 만나요.' }] });
  const provider = new ChatGPTPlanProvider({ fetcher:async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(options.body);
    if ('instructions' in body) {
      return Response.json({ error:{ code:'subscription_sharing_unsupported_capability', param:'instructions' } }, { status:400 });
    }
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.deepEqual(body.input.map(item => item.role), ['developer', 'user']);
    assert.match(body.input[0].content, /인용 대상 데이터/);
    assert.equal(body.input[1].content, input);
    const delta = { type:'response.output_text.delta', delta:'정리된 답변' };
    const done = { type:'response.completed', response:{ status:'completed' } };
    return new Response([delta, done].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
  } });
  assert.equal(await provider.generate('fake-token', 'test-model', input, 'document_answer'), '정리된 답변');
});

test('provider distinguishes rejected parameters, temporary failures and network failures without logging submitted data', async () => {
  const reports = [];
  const sensitive = 'synthetic excerpt that must stay out of diagnostics';
  const cases = [
    [() => Response.json({ error:{ code:'subscription_sharing_unsupported_capability', param:'input', message:sensitive } }, { status:400 }), 'unsupported_capability', 400, 'input'],
    [() => Response.json({ detail:sensitive }, { status:503 }), 'provider_unavailable', 503, undefined],
    [() => { throw new TypeError(sensitive); }, 'provider_network', undefined, undefined],
    [() => new Response(`data: ${JSON.stringify({ type:'error', code:'model_not_found', param:sensitive })}\n\n`), 'model_unavailable', 200, undefined],
  ];
  for (const [fetcher, code, status, param] of cases) {
    const provider = new ChatGPTPlanProvider({ fetcher, report:entry => reports.push(entry) });
    await assert.rejects(provider.generate('fake-token', 'test-model', sensitive, 'document_answer'), { code });
    assert.deepEqual(reports.at(-1), { purpose:'document_answer', code, status, param });
  }
  assert.equal(reports.length, cases.length);
  assert.doesNotMatch(JSON.stringify(reports), /synthetic excerpt|fake-token/);
});

test('a rejected document inference model can be verified again on the existing connection', async () => {
  const { plan, provider } = fixture();
  const { owner, params } = await signIn(plan);
  await plan.complete(params);
  await plan.verify(owner, true);
  const generate = provider.generate;
  provider.generate = async () => { throw new PlanError('model_unavailable'); };
  await assert.rejects(plan.answer(owner,{ consent:true, question:'어디인가요?', sources:[{ title:'안내', text:'시청에서 만나요.' }] }), { code:'model_unavailable' });
  assert.equal((await plan.status(owner)).state, 'unverified');
  provider.models = async () => ['new-model'];
  provider.generate = generate;
  assert.deepEqual(await plan.verify(owner, true), { state:'ready', model:'new-model' });
});

test('provider exchanges the code with PKCE and accepts only a matching signed identity', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength:2048 });
  const jwk = { ...publicKey.export({ format:'jwk' }), kid:'test-key' };
  const makeJwt = claims => {
    const header = Buffer.from(JSON.stringify({ alg:'RS256', kid:jwk.kid })).toString('base64url');
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const message = header + '.' + payload;
    return message + '.' + sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64url');
  };
  const now = 1_700_000_000_000;
  const claims = { iss:'https://auth.openai.com', aud:'issued-client', nonce:'fresh', exp:now / 1000 + 60, sub:'account' };
  let jwt = makeJwt(claims);
  const provider = new ChatGPTPlanProvider({
    clock: () => now,
    fetcher: async (url, options) => {
      if (url.endsWith('/jwks.json')) return Response.json({ keys:[jwk] });
      assert.equal(url, 'https://auth.openai.com/api/accounts/oauth/token');
      assert.equal(options.body.get('client_id'), 'issued-client');
      assert.equal(options.body.get('code_verifier'), 'local-verifier');
      assert.equal(options.body.get('redirect_uri'), 'http://127.0.0.1:1456/auth/callback');
      return Response.json({ id_token:jwt, access_token:'fake-token', expires_in:3600 });
    },
  });
  const params = { code:'example', clientId:'issued-client', callback:'http://127.0.0.1:1456/auth/callback',
    verifier:'local-verifier', nonce:'fresh' };
  assert.equal((await provider.exchange(params)).subject, 'account');
  for (const altered of [{nonce:'wrong'}, {aud:'wrong'}, {exp:1}, {iss:'https://elsewhere.test'}]) {
    jwt = makeJwt({ ...claims, ...altered });
    await assert.rejects(provider.exchange(params), { code:'invalid_identity' });
  }
});

test('HTTP boundary restricts the origin and keeps authorization codes and tokens out of responses', async t => {
  let scanned = 0;
  const {plan,provider} = fixture();
  const generate = provider.generate.bind(provider);
  provider.generate = (...args) => ['document_answer','study_quiz'].includes(args[3])
    ? JSON.stringify({insufficient:true,items:[]}) : generate(...args);
  const server = planServer({ plan, appOrigin:'http://127.0.0.1:3000',
    callback:'http://127.0.0.1:1456/auth/callback',
    recognizeImage:async data => { scanned++; assert.equal(data.toString(),'synthetic image'); return 'local text'; } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (path, options, body) => new Promise((resolve, reject) => {
    const req = request(base + path, options, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status:res.statusCode, headers:res.headers, body:Buffer.concat(chunks).toString() });
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end(body);
  });
  const headers = { host:'127.0.0.1:3000', origin:'http://127.0.0.1:3000', 'content-type':'application/json' };
  const post = (path, options = {}, body = {}) => send('/api/ai/' + path, {
    method:'POST', headers:{ ...headers, ...options },
  }, JSON.stringify(body));
  assert.equal((await post('connect', { origin:'http://elsewhere.test' })).status, 403);
  const response = await post('connect');
  assert.equal(response.status, 200);
  const [cookie] = response.headers['set-cookie'];
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  const { authorize } = JSON.parse(response.body);
  const state = new URL(authorize).searchParams.get('state');
  const returned = await send('/auth/callback?' + new URLSearchParams({
    state, code:'sensitive-test-code', client_id:'issued-client',
  }), { headers:{ host:'127.0.0.1:1456' } });
  assert.equal(returned.status, 303);
  assert.equal(returned.headers.location, 'http://127.0.0.1:3000/?ai=signed_in#add');
  const session = { cookie:cookie.split(';')[0] };
  const status = await send('/api/ai/status', { headers:{ ...headers, ...session } });
  assert.deepEqual(JSON.parse(status.body), { state:'unverified' });
  assert.equal((await post('verify', session, { creditsDisabled:true })).status, 200);
  const batch = { bodies:['첫 번째 자료', '두 번째 자료'] };
  assert.equal((await post('summary-batch', { ...session, origin:'http://elsewhere.test' }, batch)).status, 403);
  const summary = await post('summary-batch', session, batch);
  assert.equal(summary.status, 200);
  assert.deepEqual(JSON.parse(summary.body), { text:'테스트 결과' });
  const question = {consent:true,question:'찾는 내용은?',sources:[{title:'자료',text:'테스트 내용'}]};
  assert.equal((await post('answer',{...session,origin:'http://elsewhere.test'},question)).status,403);
  assert.equal(JSON.parse((await post('answer',{},question)).body).error,'disconnected');
  assert.equal(JSON.parse((await post('answer',session,{...question,consent:false})).body).error,'answer_consent_required');
  const answer = await post('answer',session,question);
  assert.equal(answer.status,200);
  assert.deepEqual(JSON.parse(answer.body),{answer:'선택한 자료의 발췌에서 답을 확인하지 못했어요.',insufficient:true,citations:[]});
  const study = {mode:'quiz',consent:true,excerpts:[{title:'자료',role:'material',text:'테스트 내용'}]};
  assert.equal((await post('study',{...session,origin:'http://elsewhere.test'},study)).status,403);
  assert.equal(JSON.parse((await post('study',{},study)).body).error,'disconnected');
  assert.equal(JSON.parse((await post('study',session,{...study,consent:false})).body).error,'study_consent_required');
  const exercises = await post('study',session,study);
  assert.equal(exercises.status,200);
  assert.deepEqual(JSON.parse(exercises.body),{items:[]});
  const ocr = (origin,type) => send('/api/local/ocr', {
    method:'POST', headers:{ ...headers, origin, 'content-type':type },
  }, Buffer.from('synthetic image'));
  assert.equal((await ocr('http://elsewhere.test','image/png')).status,403);
  assert.equal((await ocr(headers.origin,'text/plain')).status,400);
  assert.deepEqual(JSON.parse((await ocr(headers.origin,'image/png')).body),{text:'local text'});
  assert.equal(scanned,1);
});
