(() => {
  'use strict';

  const conversationWords = new Set(['지난번','지난번에','저장한','저장했던','보관한','보관했던','찾아줘',
    '찾아주세요','보여줘','보여주세요','관련된','관한','어떤','언젠가','찾아','보여']);
  const particles = /^([가-힣]{2,}?)(?:에서는|으로는|에게는|에서|으로|에게|에는|에도|부터|까지|이랑|처럼|이나|의|을|를|은|는|이|가|에|와|과)$/u;
  const escapePattern = text => text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const korean = word => /^[가-힣]+$/u.test(word);
  const flexibleSpacing = (word, ocr) => korean(word) && word.length >= (ocr ? 2 : 3)
    ? [...word].join(ocr ? '[^\\S\\r\\n]*' : '\\s*') : escapePattern(word);
  const lastQueries = new Map();

  function prepare(input, ocr = false) {
    const text = input.slice(0,300).normalize('NFKC').toLowerCase().trim();
    const lastQuery = lastQueries.get(ocr);
    if (lastQuery?.text === text) return lastQuery;
    const tokens = text.match(/[\p{L}\p{M}\p{N}]+/gu) || (text ? [text] : []);
    const relevant = tokens.filter(word => !conversationWords.has(word));
    const words = [...new Set(relevant.length ? relevant : tokens)].slice(0,14).map(word => {
      const root = word.match(particles)?.[1];
      const patterns = [escapePattern(word),flexibleSpacing(word,ocr),...(root?[flexibleSpacing(root,ocr)]:[])];
      const pattern = [...new Set(patterns)].join('|');
      return { word,root,pattern,exact:new RegExp(patterns[0],'iu'),flexible:new RegExp(pattern,'iu') };
    });
    const phrase = words.length > 1 ? new RegExp(words.map((word,index) => {
      const gap = index === 0 ? '' : korean(words[index-1].word) && korean(word.word) ? '\\s*' : '\\s+';
      return gap+'(?:'+word.pattern+')';
    }).join(''),'iu') : null;
    const highlight = words.length ? new RegExp('('+words.map(word => word.pattern).join('|')+')','giu') : null;
    const query = { text,words,phrase,highlight };
    lastQueries.set(ocr,query);
    return query;
  }

  function excerpt(text, match) {
    const start = Math.max(0,match.index-18);
    const end = match.index+Math.max(match[0].length,82);
    const snippet = text.slice(start,end).replace(/(?:^|\n)#+\s*/g,' ').replace(/\s+/g,' ').trim();
    return (start ? '…' : '')+snippet+(end < text.length ? '…' : '');
  }

  function find(record, query, categoryName) {
    if (!query.words.length) return null;
    const fields = [
      ['제목',record.title,10], ['파일명',record.filename,10], ['태그',record.tags?.join(' '),8],
      ['본문',record.body,6], ['내 메모',record.notes,7], ['AI 요약',record.organization?.summary,5],
      ['AI 태그',record.organization?.tags?.join(' '),5], ['링크',record.url,4], ['자료 설명',record.description,3],
      ['결정 메모',record.decision?.text,3], ['카테고리',categoryName,1],
    ];
    const bestByWord = query.words.map(() => 0);
    let strongest = null;
    let phraseBonus = 0;
    let exactBonus = 0;
    const ocrQuery = record.ocr ? prepare(query.text,true) : null;
    for (const [field,value,weight] of fields) {
      if (!value) continue;
      const fieldQuery = ocrQuery && (field === '본문' || field === '자료 설명') ? ocrQuery : query;
      const text = value.normalize('NFKC');
      let count = 0;
      let first = null;
      let fieldScore = 0;
      fieldQuery.words.forEach((word,index) => {
        const exact = word.exact.exec(text);
        const match = exact || word.flexible.exec(text);
        if (!match) return;
        const score = weight+(exact?2:0);
        bestByWord[index] = Math.max(bestByWord[index],score);
        first ||= match;
        count++;
        fieldScore += score;
      });
      if (!first) continue;
      const phrase = count === fieldQuery.words.length && fieldQuery.phrase?.exec(text);
      const exact = weight === 10 && text.toLowerCase().trim() === query.text;
      if (phrase) phraseBonus = Math.max(phraseBonus,10+weight);
      if (exact) exactBonus = 100;
      const strength = count*22+fieldScore+(phrase?10:0)+(exact?100:0);
      if (!strongest || strength > strongest.strength) strongest = { field,text,match:phrase || first,strength };
    }
    if (!strongest) return null;
    const score = bestByWord.reduce((sum,wordScore) => sum+(wordScore ? wordScore+22 : 0),0)+phraseBonus+exactBonus;
    return { score,exact:exactBonus > 0,field:strongest.field,snippet:excerpt(strongest.text,strongest.match) };
  }

  window.DropSearch = { prepare,find };
})();
