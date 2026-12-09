(() => {
  'use strict';
  const model = 'e5-small-int8-761b726';
  const generation = model+'-passages-1';
  const chunkSize = 480;
  const stride = 400;
  const batchSize = 8;

  function fields(record) {
    return [record.body,record.notes,record.title,record.tags?.join(' · '),record.organization?.summary];
  }

  function sameSource(a,b) {
    if (!a || !b || b.demo || b.deletedAt || b.status === 'reading' || a.mime !== b.mime) return false;
    const current = fields(b);
    return fields(a).every((text,index) => text === current[index]);
  }

  function passages(record,texts) {
    const slices = [];
    function append(text,field,page=null) {
      const points = Array.from((text || '').trim());
      for (let offset=0; offset<points.length; offset+=stride) {
        const end = Math.min(points.length,offset+chunkSize);
        const quote = points.slice(offset,end).join('').trim();
        if (quote) slices.push({field,page,quote});
        if (end === points.length) break;
      }
    }
    const [body,notes,title,tags,summary] = texts;
    if (record.mime === 'application/pdf' && body) {
      const pages = body.split(/^## (\d+)페이지\s*$/m);
      append(pages[0],'본문');
      for (let i=1;i<pages.length;i+=2) append(pages[i+1],'본문',Number(pages[i]));
    } else append(body,'본문');
    append(notes,'내 메모');
    append(title,'제목');
    append(tags,'태그');
    append(summary,'AI 요약');
    return slices;
  }

  async function embed(kind,texts,signal) {
    const response = await fetch('/api/local/embeddings',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind,texts}),
      signal:AbortSignal.any([signal,AbortSignal.timeout(45000)]),
    });
    if (!response.ok) throw new Error('의미 검색을 사용할 수 없어요.');
    const data = await response.json();
    if (data.model !== model || !Array.isArray(data.vectors) || data.vectors.length !== texts.length ||
      data.vectors.some(vector => !Array.isArray(vector) || vector.length !== 384 || !vector.every(Number.isFinite))) {
      throw new Error('의미 검색 모델을 확인하지 못했어요.');
    }
    return data.vectors.map(vector => Float32Array.from(vector));
  }

  function create({store,encode = embed}) {
    async function index(record,signal) {
      const texts = fields(record);
      const fingerprint = JSON.stringify([record.mime,...texts]);
      const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(fingerprint));
      const signature = Array.from(new Uint8Array(digest),byte => byte.toString(16).padStart(2,'0')).join('');
      const [cached,current] = await Promise.all([store.getSemanticIndex(record.id),store.get(record.id)]);
      if (!sameSource(record,current)) return [];
      if (cached?.generation === generation && cached.signature === signature) return cached.chunks;
      const chunks = passages(record,texts);
      for (let offset=0;offset<chunks.length;offset+=batchSize) {
        signal.throwIfAborted();
        const batch = chunks.slice(offset,offset+batchSize);
        const vectors = await encode('passage',batch.map(chunk => chunk.quote),signal);
        batch.forEach((chunk,index) => { chunk.vector = vectors[index]; });
      }
      signal.throwIfAborted();
      const saved = await store.saveSemanticIndex(record.id,{generation,signature,chunks},latest => sameSource(record,latest));
      return saved ? chunks : [];
    }

    async function search(records,query,signal,onProgress) {
      const hits = new Map();
      const [vector] = await encode('query',[query],signal);
      for (const [indexInList,record] of records.entries()) {
        signal.throwIfAborted();
        const chunks = await index(record,signal);
        let best;
        for (const {vector: candidate,...excerpt} of chunks) {
          const similarity = candidate.reduce((sum,value,i) => sum+value*vector[i],0);
          const metadata = excerpt.field === '제목' || excerpt.field === '태그';
          const score = similarity-(metadata ? 0.025 : 0);
          if (!best || score > best.score) best = {...excerpt,score};
        }
        if (best) hits.set(record.id,{source:record,...best});
        onProgress(indexInList+1,records.length);
      }
      return hits;
    }

    async function answerPassages(records,question,signal,keywordScore) {
      const deadline = AbortSignal.any([signal,AbortSignal.timeout(8000)]);
      const ranked = new Map();
      try {
        const [query] = await encode('query',[question.slice(0,300)],deadline);
        for (const record of records) {
          const chunks = (await index(record,deadline)).filter(chunk => chunk.field === '본문');
          if (!chunks.length) continue;
          const score = chunk => chunk.vector.reduce((sum,value,i) => sum+value*query[i],0);
          ranked.set(record.id,chunks.map(chunk => ({chunk,score:score(chunk)}))
            .sort((a,b) => b.score-a.score).slice(0,3).map(({chunk}) => chunk));
        }
      } catch { signal.throwIfAborted(); }
      const suggestions = records.map(record => {
        const options = ranked.get(record.id) || passages(record,[record.body])
          .map(chunk => ({chunk,score:keywordScore(chunk.quote)})).sort((a,b) => b.score-a.score)
          .slice(0,3).map(({chunk}) => chunk);
        return options.map(({page,quote}) => ({id:record.id,title:record.title.slice(0,120),page,text:quote.slice(0,600)}));
      });
      const context = [];
      for (let depth=0;depth<3;depth++) {
        for (const choices of suggestions) {
          if (choices[depth]) context.push(choices[depth]);
        }
      }
      return context.slice(0,12);
    }
    return { search,answerPassages };
  }

  function merge(lexical,hits,eligible) {
    const candidates = eligible.map(record => ({record,hit:hits.get(record.id)})).filter(({record,hit}) =>
      hit && sameSource(hit.source,record)).sort((a,b) => b.hit.score-a.hit.score);
    const minimum = Math.max(0.79,(candidates[0]?.hit.score || 0)-0.055);
    const rows = new Map(lexical.map((row,index) => [row.record.id,{...row,rank:1/(60+index+1)}]));
    for (const [i,{record,hit}] of candidates.filter(({hit}) => hit.score >= minimum).slice(0,50).entries()) {
      const keyword = rows.get(record.id);
      const match = keyword?.match || {field:'의미 일치 · '+hit.field+(hit.page?' '+hit.page+'쪽':''),
        snippet:hit.quote.replace(/\s+/g,' ').slice(0,150),page:hit.page};
      rows.set(record.id,{record,match,rank:(keyword?.rank || 0)+1/(60+i+1)});
    }
    return [...rows.values()].sort((a,b) => Number(Boolean(b.match?.exact))-Number(Boolean(a.match?.exact)) || b.rank-a.rank);
  }

  window.DropSemantic = { create, merge };
})();
