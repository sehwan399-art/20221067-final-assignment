(() => {
  'use strict';
  const normalize = text => (text || '').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
  const searchable = record => record && !record.deletedAt && !record.demo;
  const hasText = record => searchable(record) && Boolean(record.body?.trim());
  const revision = /[\s_-]*(?:v(?:er)?[\s._-]*\d+(?:\.\d+)*|(?:초안|수정|개정|최종|확정)(?:본|안)?[\s_-]*\d*|\d{4}[._-]\d{2}[._-]\d{2})$/i;
  function titleStem(record) {
    let title = normalize(record.title).replace(/\.[a-z0-9]{2,5}$/,'');
    while (revision.test(title)) title = title.replace(revision,'').trim();
    return title.replace(/[\s_-]+/g,'');
  }

  function versionCandidate(record, records) {
    if (!hasText(record)) return null;
    const stem = titleStem(record);
    if (stem.length < 3) return null;
    return records.filter(other => hasText(other) && other.id !== record.id &&
      other.createdAt <= record.createdAt && titleStem(other) === stem &&
      normalize(other.body) !== normalize(record.body))
      .sort((a,b) => b.createdAt-a.createdAt)[0] || null;
  }

  function pages(text) {
    const parts = [{ page:null, text:'' }];
    for (const line of (text || '').split(/\r?\n/)) {
      const heading = line.match(/^##\s+(\d+)페이지\s*$/);
      if (heading) parts.push({ page:Number(heading[1]), text:'' });
      else parts.at(-1).text += line+'\n';
    }
    return parts.filter(part => part.text.trim());
  }

  function locateQuote(body, quote) {
    const key = normalize(quote);
    if (!key) return null;
    return pages(body).find(part => normalize(part.text).includes(key)) || null;
  }

  function compareVersions(previous, current) {
    const entries = text => pages(text).flatMap(part => part.text.split(/\n+/).map(line =>
      ({ page:part.page, text:line.trim() })).filter(item => item.text));
    const oldLines = entries(previous);
    const newLines = entries(current);
    const byText = new Map();
    newLines.forEach((line,index) => {
      const key = normalize(line.text);
      if (!byText.has(key)) byText.set(key,[]);
      byText.get(key).push(index);
    });
    const paired = new Set();
    const removed = oldLines.filter(line => {
      const candidates = byText.get(normalize(line.text));
      if (!candidates?.length) return true;
      paired.add(candidates.pop());
      return false;
    });
    const added = newLines.filter((_line,index) => !paired.has(index));
    const shape = text => normalize(text).replace(/\d[\d,.]*/g,'#');
    const byShape = new Map();
    const removedShapes = new Map();
    for (const line of removed) {
      const key = shape(line.text);
      removedShapes.set(key,(removedShapes.get(key) || 0)+1);
    }
    for (const line of added) {
      const key = shape(line.text);
      if (!byShape.has(key)) byShape.set(key,[]);
      byShape.get(key).push(line);
    }
    const changes = [];
    const used = new Set();
    for (const before of removed) {
      const key = shape(before.text);
      const candidates = byShape.get(key);
      // Repeated labels can describe different things. Show these as additions/removals.
      if (removedShapes.get(key) === 1 && candidates?.length === 1) {
        const after = candidates[0];
        used.add(after);
        changes.push({ before,after });
      }
    }
    const pairedBefore = new Set(changes.map(change => change.before));
    return [
      ...changes,
      ...removed.filter(line => !pairedBefore.has(line)).map(before => ({ before,after:null })),
      ...added.filter(line => !used.has(line)).map(after => ({ before:null,after })),
    ];
  }

  function sourceMatches(record, records) {
    if (!hasText(record) || !['note','image'].includes(record.kind)) return [];
    const full = record.body.trim();
    if (full.length > 1600) return [];
    const fragments = [full,...full.split(/\r?\n/).sort((a,b) => b.length-a.length).slice(0,4)]
      .filter(text => normalize(text).length >= 18);
    const matches = [];
    for (const other of records) {
      if (!hasText(other) || other.id === record.id || other.kind === 'image' ||
          normalize(other.body) === normalize(record.body)) continue;
      for (const quote of fragments) {
        const found = locateQuote(other.body,quote);
        if (!found) continue;
        matches.push({ record:other, quote:quote.trim(), page:found.page });
        break;
      }
    }
    return matches.sort((a,b) => b.quote.length-a.quote.length || a.record.createdAt-b.record.createdAt).slice(0,3);
  }

  function reviewsFor(record, records) {
    const byId = new Map(records.filter(searchable).map(item => [item.id,item]));
    const seen = new Set([record.id]);
    const results = [];
    let previous = record.versionOf ? byId.get(record.versionOf) : versionCandidate(record,records);
    while (previous && !seen.has(previous.id)) {
      seen.add(previous.id);
      const decision = previous.decision;
      if (decision?.quote && locateQuote(previous.body,decision.quote) &&
          !locateQuote(record.body,decision.quote) && !(record.reviewed || []).includes(previous.id)) {
        results.push({ record:previous,decision });
      }
      previous = byId.get(previous.versionOf);
    }
    return results;
  }

  function matchesWatch(watch, record) {
    if (!searchable(record) || record.createdAt < watch.createdAt || !watch.terms.length) return false;
    if (watch.category !== 'all' && watch.category !== record.category) return false;
    if (watch.kind !== 'all' && watch.kind !== record.kind &&
        !(watch.kind === 'document' && record.kind === 'presentation')) return false;
    const text = normalize([record.title,record.body,record.notes,record.description,record.url,
      ...(record.tags || []),record.organization?.summary,...(record.organization?.tags || [])].join(' '));
    return watch.terms.every(term => text.includes(normalize(term)));
  }

  const planStoppingErrors = new Set(['limited','disconnected','unverified','awaiting_login',
    'reauth_required','permission_required','ineligible']);
  const batchStoppingErrors = new Set([...planStoppingErrors,'unavailable','busy','provider_error','service_error']);
  const organizeLimit = 12000;

  function createOrganizer({ store, enabled, request, status, publish, exclusive = job => job(),
    recoverInterrupted = false, clock = Date.now }) {
    let running;
    let scheduled = false;
    let resumeRequested = false;
    const privateJob = record => hasText(record) && record.status !== 'reading' && record.organization;
    async function drain(resume) {
      if (!enabled()) return;
      const snapshot = await store.all();
      for (const record of snapshot.filter(privateJob)) {
        const job = record.organization;
        if (job.state !== 'running' || (!recoverInterrupted && clock()-job.startedAt <= 130000)) continue;
        const recovered = await store.patch(record.id,current => privateJob(current)?.state === 'running' &&
          current.organization.startedAt === job.startedAt ? {
            organization:resume ? { state:'queued' } : { state:'held',error:'interrupted' },
          } : null);
        if (recovered) publish(recovered);
      }
      const blocked = snapshot.filter(record => privateJob(record) && record.organization.state === 'held' &&
        planStoppingErrors.has(record.organization.error));
      let reconnected = false;
      if (!resume && blocked.length) {
        if (!status || blocked.some(record => record.organization.error === 'ineligible')) return;
        const current = await status().catch(() => null);
        if (current?.state !== 'ready') return;
        reconnected = true;
      }
      if (resume || reconnected) {
        for (const record of snapshot.filter(privateJob)) {
          const next = await store.patch(record.id,current => {
            const job = privateJob(current);
            const canRetry = job?.state === 'held' && (resume || planStoppingErrors.has(job.error));
            return canRetry ? { organization:{ state:'queued' } } : null;
          });
          if (next) publish(next);
        }
      }

      while (enabled()) {
        const record = (await store.all()).find(item => privateJob(item) && item.organization.state === 'queued');
        if (!record) return;
        const startedAt = clock();
        const claimed = await store.patch(record.id,current => privateJob(current) && current.organization.state === 'queued'
          ? { organization:{ state:'running',startedAt } } : null);
        if (!claimed) continue;
        publish(claimed);
        const finish = async (organization, category=null) => {
          const updated = await store.patch(record.id,current => {
            if (current.organization?.state !== 'running' || current.organization.startedAt !== startedAt) return null;
            if (!hasText(current) || current.body !== claimed.body) return { organization:{ state:'held',error:'interrupted' } };
            return { organization, ...(!current.categoryManual && category ? { category, topic:'' } : {}) };
          });
          if (updated) publish(updated);
        };
        try {
          const categories = (await store.getCategories()).map(({ id,name }) => ({ id,name }));
          if (!enabled()) {
            await finish({ state:'queued' });
            return;
          }
          const latest = store.get ? await store.get(record.id) : claimed;
          if (!hasText(latest) || latest.body !== claimed.body) {
            await finish({ state:'held',error:'interrupted' });
            continue;
          }
          if (!enabled()) {
            await finish({ state:'queued' });
            return;
          }
          const text = claimed.body.slice(0,organizeLimit).replace(/[\uD800-\uDBFF]$/,'');
          const result = await request({ consent:true, text,categories });
          const existing = await store.getCategories();
          const category = existing.some(group => group.id === result.category) ? result.category : null;
          await finish({ state:'ready', summary:result.summary, tags:result.tags, evidence:result.evidence,
            partial:Boolean(claimed.partial || text.length < claimed.body.length) },category);
        } catch (error) {
          const code = error.message || 'service_error';
          await finish({ state:'held',error:code });
          if (batchStoppingErrors.has(code)) return;
        }
      }
    }

    function run({ resume = false } = {}) {
      if (!enabled()) return Promise.resolve();
      scheduled = true;
      resumeRequested ||= resume;
      if (!running) {
        running = exclusive(async () => {
          while (scheduled && enabled()) {
            scheduled = false;
            const retry = resumeRequested;
            resumeRequested = false;
            await drain(retry);
          }
        }).finally(() => { running = null; });
      }
      return running;
    }
    return { run };
  }

  const api = { pages, locateQuote, versionCandidate, compareVersions, sourceMatches, reviewsFor, matchesWatch, createOrganizer };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.DropIntelligence = api;
})();
