import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { studyInput, studyResult } from './study.mjs';

export const issuer = 'https://auth.openai.com';
export const resource = 'https://api.openai.com/v1';
export const maxText = 12000;
const maxBatchDocuments = 8;
const registrationClient = 'dynamic_agent_client';
const requestedScopes = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const nonce = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const shortText = (value,limit) => typeof value === 'string' && Boolean(value.trim()) && value.length <= limit;

function parseModelJson(response, errorCode, allowFramed = false) {
  try { return JSON.parse(response.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')); }
  catch {
    if (allowFramed && typeof response==='string') {
      const frames = [...response.matchAll(/```json[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/gi)];
      if (frames.length===1) {
        try { return JSON.parse(frames[0][1]); } catch {}
      }
    }
    throw new PlanError(errorCode);
  }
}

export class PlanError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function permitsPlan(scope) {
  const scopes = (scope || '').split(/\s+/);
  return scopes.includes('chatgpt.tokens.use.direct') && scopes.includes('resource.invoke');
}

export class PlanSession {
  constructor({ store, provider, callback, clock = Date.now, reportStudy = () => {} }) {
    this.store = store;
    this.provider = provider;
    this.callback = callback;
    this.clock = clock;
    this.reportStudy = reportStudy;
  }

  async exclusive(operation) {
    if (this.busy) throw new PlanError('busy');
    this.busy = true;
    try { return await operation(); }
    finally { this.busy = false; }
  }

  async start(existingOwner) {
    return this.exclusive(async () => {
      const saved = await this.store.read();
      if (!saved.hostId) {
        saved.hostId = 'urn:uuid:' + randomUUID();
        await this.store.write(saved);
      }
      const owner = existingOwner && digest(existingOwner) === saved.ownerHash ? existingOwner : nonce();
      const attempt = {
        ownerHash: digest(owner), state: nonce(), nonce: nonce(), verifier: nonce(),
        clientId: saved.clientId, subject: saved.subject,
        expiresAt: this.clock() + 600_000,
      };
      const url = new URL('/api/accounts/authorize', issuer);
      url.search = new URLSearchParams({
        client_id: attempt.clientId || registrationClient,
        ext_agent_host_id: saved.hostId,
        response_type: 'code',
        redirect_uri: this.callback,
        scope: requestedScopes,
        resource,
        state: attempt.state,
        nonce: attempt.nonce,
        code_challenge_method: 'S256',
        code_challenge: digest(attempt.verifier),
      });
      if (!attempt.clientId) url.searchParams.set('agent_name_hint', 'Drop');
      if (attempt.clientId && saved.state === 'permission_required') url.searchParams.set('prompt', 'consent');
      this.attempt = attempt;
      this.loginFailure = undefined;
      return { authorize: url.href, owner };
    });
  }

  async complete(params) {
    return this.exclusive(async () => {
      const attempt = this.attempt;
      if (!attempt || attempt.expiresAt <= this.clock() || params.get('state') !== attempt.state) {
        throw new PlanError('invalid_state');
      }
      try {
        const error = params.get('error');
        if (error) throw new PlanError(error === 'access_denied' ? 'declined' : 'authorization_error');
        const issued = params.get('client_id');
        const clientId = issued || attempt.clientId;
        const code = params.get('code');
        if (!clientId || clientId === registrationClient || !code || (attempt.clientId && clientId !== attempt.clientId)) {
          throw new PlanError('invalid_callback');
        }
        const tokens = await this.provider.exchange({ ...attempt, clientId, code, callback: this.callback });
        if (attempt.subject && attempt.subject !== tokens.subject) throw new PlanError('account_mismatch');
        const { hostId } = await this.store.read();
        await this.store.write({
          hostId, clientId, ownerHash: attempt.ownerHash, subject: tokens.subject, tokens,
          state: permitsPlan(tokens.scope) ? 'unverified' : 'permission_required',
        });
      } catch (error) {
        this.loginFailure = {
          ownerHash: attempt.ownerHash,
          expiresAt: this.clock() + 600_000,
          code: error instanceof PlanError ? error.code : 'provider_error',
        };
        throw error;
      } finally {
        this.attempt = undefined;
      }
    });
  }

  async status(owner) {
    if (!owner) return { state: 'disconnected' };
    const ownerHash = digest(owner);
    if (this.attempt?.ownerHash === ownerHash && this.attempt.expiresAt > this.clock()) {
      return { state: 'awaiting_login' };
    }
    const saved = await this.store.read();
    const current = ownerHash === saved.ownerHash
      ? { state: saved.state || 'disconnected', model: saved.model }
      : { state: 'disconnected' };
    if (this.loginFailure?.ownerHash === ownerHash && this.loginFailure.expiresAt > this.clock()) {
      current.error = this.loginFailure.code;
    }
    if (this.attempt?.ownerHash === ownerHash) current.error = 'invalid_state';
    return current;
  }

  async credentials(owner, verifying) {
    const saved = await this.store.read();
    if (!owner || digest(owner) !== saved.ownerHash || !saved.tokens) {
      throw new PlanError(saved.state === 'reauth_required' && owner && digest(owner) === saved.ownerHash
        ? 'reauth_required' : 'disconnected');
    }
    if (!permitsPlan(saved.tokens.scope)) throw new PlanError('permission_required');
    if (verifying ? !['unverified', 'ready', 'limited'].includes(saved.state) : saved.state !== 'ready') {
      throw new PlanError(saved.state);
    }
    return saved;
  }

  async request(saved, run) {
    try {
      if (saved.tokens.expiresAt <= this.clock() + 30_000) {
        saved.tokens = await this.provider.refresh(saved.clientId, saved.tokens);
        if (!permitsPlan(saved.tokens.scope)) {
          await this.store.write({ ...saved, state: 'permission_required' });
          throw new PlanError('permission_required');
        }
        await this.store.write(saved);
      }
      return await run(saved.tokens.accessToken);
    } catch (error) {
      if (error instanceof PlanError && error.code === 'limited') {
        await this.store.write({ ...saved, state: 'limited' });
      }
      if (error instanceof PlanError && error.code === 'reauth_required') {
        await this.store.write({ ...saved, state: 'reauth_required', tokens: undefined });
      }
      if (error instanceof PlanError && error.code === 'model_unavailable') {
        await this.store.write({ ...saved, state: 'unverified', model: undefined });
      }
      throw error;
    }
  }

  async verify(owner, creditsDisabled) {
    if (creditsDisabled !== true) throw new PlanError('usage_confirmation_required');
    return this.exclusive(async () => {
      const saved = await this.credentials(owner, true);
      const model = await this.request(saved, async token => {
        const [first] = await this.provider.models(token);
        if (!first) throw new PlanError('no_model');
        await this.provider.generate(token, first, 'Reply only with OK.');
        return first;
      });
      await this.store.write({ ...saved, state: 'ready', model });
      return { state: 'ready', model };
    });
  }

  async summarize(owner, text) {
    if (typeof text !== 'string' || !text.trim() || text.length > maxText) throw new PlanError('invalid_text');
    return this.runInference(owner, text, 'summary');
  }

  async summarizeBatch(owner, bodies) {
    if (!Array.isArray(bodies) || bodies.length < 2 || bodies.length > maxBatchDocuments ||
        bodies.some(text => typeof text !== 'string' || !text.trim()) ||
        bodies.reduce((length, text) => length + text.length, 0) > maxText) {
      throw new PlanError('invalid_batch');
    }
    const documents = bodies.map((text, index) => ({ source: index + 1, text }));
    return this.runInference(owner, JSON.stringify(documents), 'batch_summary');
  }

  async organize(owner, { text, categories, consent }) {
    if (consent !== true) throw new PlanError('automatic_consent_required');
    if (typeof text !== 'string' || !text.trim() || text.length > maxText ||
        !Array.isArray(categories) || categories.length > 200 ||
        categories.some(group => !group || typeof group.id !== 'string' ||
          !/^[A-Za-z0-9-]{1,96}$/.test(group.id) || typeof group.name !== 'string' ||
          !group.name.trim() || group.name.length > 64)) {
      throw new PlanError('invalid_text');
    }
    const allowed = categories.map(({ id,name }) => ({ id,name }));
    const parsed = parseModelJson(await this.runInference(owner,JSON.stringify({text,categories:allowed}),'organize'),'invalid_organization');
    if (typeof parsed?.summary !== 'string' || !parsed.summary.trim()) throw new PlanError('invalid_organization');
    const tags = Array.isArray(parsed.tags) ? parsed.tags.filter(tag => typeof tag === 'string' && tag.trim()).map(tag => tag.trim().slice(0,48)) : [];
    const evidence = Array.isArray(parsed.evidence) ? parsed.evidence.filter(quote =>
      typeof quote === 'string' && quote.trim().length >= 8 && quote.length <= 400 && text.includes(quote)) : [];
    return {
      summary:parsed.summary.trim().slice(0,2000),
      category:allowed.some(group => group.id === parsed.category) ? parsed.category : null,
      tags:[...new Set(tags)].slice(0,8),
      evidence:[...new Set(evidence)].slice(0,4),
    };
  }

  async answer(owner, {question,sources,previous,consent}) {
    if (consent !== true) throw new PlanError('answer_consent_required');
    if (!shortText(question,600) || !Array.isArray(sources) || !sources.length || sources.length > 12 ||
        sources.some(item => !item || !shortText(item.title,120) || !shortText(item.text,1200)) ||
        (previous !== undefined && (!previous || !shortText(previous.question,600) || !shortText(previous.answer,1400)))) {
      throw new PlanError('invalid_answer_request');
    }
    const context = sources.map(({title,text},i) => ({source:i+1,title,text}));
    const recent = previous && {question:previous.question,answer:previous.answer};
    const input = JSON.stringify({question,sources:context,previous:recent});
    if (input.length > maxText) throw new PlanError('invalid_answer_request');
    const parsed = parseModelJson(await this.runInference(owner,input,'document_answer'),'invalid_answer');
    if (parsed?.insufficient === true) {
      return {answer:'선택한 자료의 발췌에서 답을 확인하지 못했어요.',insufficient:true,citations:[]};
    }
    if (parsed?.insufficient !== false || !shortText(parsed.answer,3600) || !Array.isArray(parsed.citations) ||
        !parsed.citations.length || parsed.citations.length > 6 || parsed.citations.some(item =>
          !item || !Number.isInteger(item.source) || !shortText(item.quote,240) ||
          !context[item.source-1]?.text.includes(item.quote))) {
      throw new PlanError('invalid_answer');
    }
    const citations = parsed.citations.map(({source,quote}) => ({source,quote}));
    return {answer:parsed.answer.trim(),insufficient:false,citations};
  }

  async study(owner, body) {
    if (body.consent !== true) throw new PlanError('study_consent_required');
    const context = studyInput(body);
    if (!context) throw new PlanError('invalid_study_request');
    const input = JSON.stringify(context);
    if (input.length > 24000) throw new PlanError('invalid_study_request');
    const purpose = context.mode==='survey' ? 'study_survey' : 'study_quiz';
    const response = await this.runInference(owner,input,purpose);
    let parsed;
    try { parsed = parseModelJson(response,'invalid_study_result',true); }
    catch (error) {
      this.reportStudy({mode:context.mode,reason:'invalid_json',requested:context.count});
      throw error;
    }
    const result = studyResult(parsed,context);
    const returned = Array.isArray(parsed?.items) ? parsed.items.length : null;
    if (!result || result.items.length<returned || context.mode==='quiz' && result.items.length>0 && result.items.length<context.count) {
      this.reportStudy({mode:context.mode,reason:result?'partial_result':'invalid_result',requested:context.count,
        returned,verified:result?.items.length ?? 0});
    }
    if (!result) throw new PlanError('invalid_study_result');
    return result;
  }

  async runInference(owner, input, purpose) {
    return this.exclusive(async () => {
      const saved = await this.credentials(owner, false);
      return this.request(saved, token => this.provider.generate(token, saved.model, input, purpose));
    });
  }

  async disconnect(owner) {
    return this.exclusive(async () => {
      const saved = await this.store.read();
      if (!owner || digest(owner) !== saved.ownerHash) throw new PlanError('disconnected');
      this.attempt = undefined;
      await this.store.write({ ...saved, state: 'disconnected', model: undefined, tokens: undefined });
      return !saved.tokens || await this.provider.revoke(saved.clientId, saved.tokens.refreshToken);
    });
  }
}
