const shortText = (value, limit) => typeof value === 'string' && Boolean(value.trim()) && value.length <= limit;
const key = value => value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');

const quoteForm = value => value.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');

export function studyInput({ mode, excerpts, usedTopics = [], review, count }) {
  if (!['quiz','survey'].includes(mode) || !Array.isArray(excerpts) || !excerpts.length || excerpts.length > 100) return null;
  if (excerpts.some(item => !item || item.role !== 'material' || item.title !== excerpts[0].title ||
      !shortText(item.title,120) || !shortText(item.text,1600) || (item.section !== undefined && ![1,2,3].includes(item.section)))) return null;
  if (!Array.isArray(usedTopics) || usedTopics.length > 120 ||
      usedTopics.some(topic => !shortText(topic,80) || !key(topic)) || JSON.stringify(usedTopics).length > 6000) return null;
  if (review !== undefined && (mode !== 'quiz' || !review || !shortText(review.topic,80) || !key(review.topic) ||
      !shortText(review.previous,240) || !key(review.previous))) return null;
  if (count !== undefined && (mode!=='quiz' || review || !Number.isInteger(count) || count<1 || count>10)) return null;
  return {
    mode,
    excerpts: excerpts.map(({title,role,text,section},index) => ({source:index+1,title,role,text,...(section ? {section} : {})})),
    count:mode==='survey' ? 12 : review ? 1 : count ?? 10,
    ...(review ? {review:{topic:review.topic,previous:review.previous}} : {usedTopics}),
  };
}

function citationFinder(excerpts) {
  const segmenter = new Intl.Segmenter();
  const cache = new Map();

  function recover(excerpt,needle) {
    if (!cache.has(excerpt)) {
      let normalized = '';
      const offsets = [];
      for (const {segment,index} of segmenter.segment(excerpt.text)) {
        const piece = quoteForm(segment);
        normalized += piece;
        for (let offset=0;offset<piece.length;offset++) offsets.push([index,index+segment.length]);
      }
      cache.set(excerpt,{normalized,offsets});
    }
    const {normalized,offsets} = cache.get(excerpt);
    const start = normalized.indexOf(needle);
    if (start<0) return null;
    const quote = excerpt.text.slice(offsets[start][0],offsets[start+needle.length-1][1]);
    return shortText(quote,240) && quoteForm(quote)===needle ? {source:excerpt.source,quote} : null;
  }

  return value => {
    if (!shortText(value?.quote,240)) return null;
    const quote = value.quote.trim();
    const needle = quoteForm(quote);
    if (!needle || !key(quote)) return null;
    const number = typeof value.source==='string' && /^\d{1,3}$/.test(value.source) ? Number(value.source) : value.source;
    const stated = Number.isInteger(number) ? excerpts[number-1] : null;
    if (stated?.text.includes(quote)) return {source:stated.source,quote};
    const own = stated && recover(stated,needle);
    if (own) return own;
    let match = null;
    for (const excerpt of excerpts) {
      if (excerpt===stated) continue;
      const found = recover(excerpt,needle);
      if (!found) continue;
      if (match) return null;
      match = found;
    }
    return match;
  };
}

function quizItem(item, context, findCitation) {
  const proof = findCitation(item?.proof);
  if (!proof || !shortText(item.topic,80) || !key(item.topic) || !shortText(item.prompt,240) || !key(item.prompt) ||
      !shortText(item.explanation,600) || !Array.isArray(item.choices) || item.choices.length !== 4 ||
      item.choices.some(choice => !shortText(choice,160) || !key(choice)) || new Set(item.choices.map(key)).size !== 4 ||
      !Number.isInteger(item.answer) || item.answer < 0 || item.answer >= item.choices.length) return null;
  if (context.review && (key(context.review.topic) !== key(item.topic) || key(context.review.previous) === key(item.prompt))) return null;
  return {
    topic:context.review?.topic || item.topic.trim(), prompt:item.prompt.trim(),
    choices:item.choices.map(choice => choice.trim()), answer:item.answer, explanation:item.explanation.trim(), proof,
  };
}

export function studyResult(parsed, context) {
  if (!Array.isArray(parsed?.items)) return null;
  const findCitation = citationFinder(context.excerpts);
  const used = new Set((context.usedTopics || []).map(key));
  const quotes = new Set();
  const items = [];
  if (context.mode==='survey') {
    for (const item of parsed.items.slice(0,context.count*3)) {
      const proof = findCitation(item);
      if (!proof || !shortText(item.topic,80) || !key(item.topic)) continue;
      const topic = key(item.topic);
      const quote = key(proof.quote);
      if (used.has(topic) || quotes.has(quote)) continue;
      used.add(topic);
      quotes.add(quote);
      items.push({topic:item.topic.trim(),...proof});
      if (items.length===context.count) break;
    }
    return {items};
  }
  if (parsed.insufficient === true && !parsed.items.length) return {items:[]};
  if (context.review && parsed.items.length!==1) return null;
  const prompts = new Set();
  for (const raw of parsed.items.slice(0,context.count*3)) {
    const item = quizItem(raw,context,findCitation);
    if (!item) continue;
    const topic = key(item.topic);
    const prompt = key(item.prompt);
    const quote = key(item.proof.quote);
    if (used.has(topic) || prompts.has(prompt) || quotes.has(quote)) continue;
    used.add(topic);
    prompts.add(prompt);
    quotes.add(quote);
    items.push(item);
    if (items.length===context.count) break;
  }
  return items.length ? {items} : null;
}
