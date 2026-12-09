(() => {
  'use strict';
  const limit = 2000;
  const pattern = (query, ocr = false) => new RegExp(query.normalize('NFC').trim().split(/\s+/).map(word => {
    const literal = word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    return ocr ? literal.replace(/([가-힣])(?=[가-힣])/gu,'$1[^\\S\\r\\n]*') : literal;
  }).join('\\s+'),'giu');

  function ranges(text, query, count = limit) {
    const normalized = text.normalize('NFC');
    let offsets;
    if (text !== normalized) {
      offsets = [];
      for (const { segment,index } of new Intl.Segmenter().segment(text)) {
        for (let i=0;i<segment.normalize('NFC').length;i++) offsets.push([index,index+segment.length]);
      }
    }
    const found = [];
    for (const match of normalized.matchAll(query)) {
      const last = match.index+match[0].length-1;
      found.push({start:offsets ? offsets[match.index][0] : match.index,end:offsets ? offsets[last][1] : last+1});
      if (found.length >= count) break;
    }
    return found;
  }

  function markText(container, query) {
    for (const mark of container.querySelectorAll('mark[data-document-hit]')) mark.replaceWith(mark.textContent);
    container.normalize();
    if (!query) return [];
    const walker = document.createTreeWalker(container,NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let node; (node=walker.nextNode());) nodes.push(node);
    const hits = [];
    for (const node of nodes) {
      const text = node.nodeValue;
      const found = ranges(text,query,limit-hits.length);
      if (!found.length) continue;
      const fragment = document.createDocumentFragment();
      let cursor = 0;
      for (const {start,end} of found) {
        fragment.append(text.slice(cursor,start));
        const mark = document.createElement('mark');
        mark.dataset.documentHit = '';
        mark.textContent = text.slice(start,end);
        fragment.append(mark);
        hits.push(mark);
        cursor = end;
      }
      fragment.append(text.slice(cursor));
      node.replaceWith(fragment);
      if (hits.length >= limit) break;
    }
    return hits;
  }

  function pdfFinder({load,source,preview,nativePreview}) {
    const saved = source.split(/^## (\d+)페이지[ \t]*$/m);
    const extracted = new Map();
    for (let i=1;i<saved.length;i+=2) extracted.set(Number(saved[i]),saved[i+1].trim());
    let opened, scan, task, rendering, frame, sequence = 0, disposed = false;

    function open() {
      opened ||= (async () => {
        const resource = await load();
        task = resource.task;
        if (disposed) await task.destroy();
        return {pdf:await task.promise,api:resource.api};
      })();
      return opened;
    }

    async function pages() {
      const {pdf} = await open();
      const results = [];
      for (let number=1;number<=Math.min(80,pdf.numPages) && !disposed;number++) {
        const page = await pdf.getPage(number);
        const content = await page.getTextContent();
        const runs = [];
        let text = '';
        for (const item of content.items) {
          if (typeof item.str !== 'string') continue;
          runs.push({start:text.length,end:text.length+item.str.length});
          text += item.str+(item.hasEOL?'\n':'');
        }
        const ocr = !text.trim();
        if (ocr) text = extracted.get(number) || '';
        results.push({number,text,content,runs,ocr});
      }
      return results;
    }

    async function find(query,ocrQuery) {
      const found = [];
      for (const page of await (scan ||= pages())) {
        for (const range of ranges(page.text,page.ocr ? ocrQuery : query,limit-found.length)) found.push({...range,page});
        if (found.length >= limit) break;
      }
      return found;
    }

    function reset() {
      sequence++;
      rendering?.cancel();
      preview.hidden = true;
      nativePreview.hidden = false;
    }

    async function show(hit,hits,scroll) {
      const token = ++sequence;
      rendering?.cancel();
      const {pdf,api} = await open();
      const {number,content,runs,ocr,text} = hit.page;
      const region = preview.querySelector('.pdf-find-scroll');
      const width = preview.parentElement.clientWidth;
      if (!frame || frame.number !== number || frame.width !== width) {
        const page = await pdf.getPage(number);
        if (token !== sequence) return;
        const unscaled = page.getViewport({scale:1});
        const scale = Math.max(0.2,Math.min(width/unscaled.width,1400/Math.max(unscaled.width,unscaled.height)));
        const viewport = page.getViewport({scale});
        const density = Math.min(devicePixelRatio || 1,2);
        const element = document.createElement('div');
        element.className = 'pdf-find-page';
        element.style.width = viewport.width+'px';
        element.style.height = viewport.height+'px';
        element.style.setProperty('--scale-factor',viewport.scale*viewport.userUnit);
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width*density);
        canvas.height = Math.ceil(viewport.height*density);
        const layer = document.createElement('div');
        layer.className = 'pdf-find-text';
        const boxes = document.createElement('div');
        boxes.className = 'pdf-find-boxes';
        boxes.setAttribute('aria-hidden','true');
        element.append(canvas,layer,boxes);
        const textLayer = new api.TextLayer({container:layer,viewport,textContentSource:content});
        const render = page.render({canvasContext:canvas.getContext('2d'),viewport,transform:[density,0,0,density,0,0],background:'#fff'});
        rendering = render;
        await Promise.all([render.promise,textLayer.render()]);
        if (token !== sequence) return;
        rendering = null;
        frame = {number,width,element,boxes,divs:textLayer.textDivs};
        region.replaceChildren(element);
      }
      if (token !== sequence) return;
      preview.hidden = false;
      nativePreview.hidden = true;
      frame.boxes.replaceChildren();
      const bounds = frame.element.getBoundingClientRect();
      let current;
      if (!ocr) {
        for (const match of hits) {
          if (match.page.number !== number) continue;
          for (const [i,run] of runs.entries()) {
            if (run.end <= match.start) continue;
            if (run.start >= match.end) break;
            const node = frame.divs[i]?.firstChild;
            if (!node) continue;
            const range = document.createRange();
            range.setStart(node,Math.max(0,match.start-run.start));
            range.setEnd(node,Math.min(run.end,match.end)-run.start);
            for (const box of range.getClientRects()) {
              if (!box.width || !box.height) continue;
              const marker = document.createElement('span');
              marker.className = 'pdf-find-highlight'+(match===hit?' is-current':'');
              Object.assign(marker.style,{left:box.left-bounds.left+'px',top:box.top-bounds.top+'px',width:box.width+'px',height:box.height+'px'});
              frame.boxes.append(marker);
              if (match===hit) current ||= marker;
            }
          }
        }
      }
      const excerpt = preview.querySelector('.pdf-find-excerpt');
      excerpt.hidden = Boolean(current);
      if (!current) {
        const mark = document.createElement('mark');
        mark.textContent = text.slice(hit.start,hit.end);
        excerpt.replaceChildren((ocr?'OCR로 읽은 본문':'읽은 본문')+' · '+number+'쪽 · '+text.slice(Math.max(0,hit.start-30),hit.start),
          mark,text.slice(hit.end,hit.end+60));
      }
      if (scroll) {
        region.scrollTop = current ? Math.max(0,current.offsetTop-region.clientHeight/2) : 0;
        region.scrollLeft = current ? Math.max(0,current.offsetLeft-region.clientWidth/2) : 0;
        preview.scrollIntoView({block:'nearest',inline:'nearest'});
      }
    }

    function destroy() {
      disposed = true;
      reset();
      task?.destroy().catch(() => {});
    }
    return {find,show,reset,destroy};
  }

  function mount({bar,content,fallback,pdf,ocr,onQuery,initialPage}) {
    const input = bar.querySelector('input');
    const counter = bar.querySelector('[role="status"]');
    const buttons = [...bar.querySelectorAll('[data-find-step]')];
    const preview = pdf && pdfFinder(pdf);
    const listeners = new AbortController();
    const options = {signal:listeners.signal};
    let composing = false, committed, hits = [], active = -1, pdfMode = false, revision = 0;

    function status(message, enabled = false) {
      counter.textContent = message;
      buttons.forEach(button => {button.disabled = !enabled;});
    }

    async function move(index,scroll = true) {
      if (!hits.length) return;
      const previous = hits[active];
      active = (index+hits.length)%hits.length;
      const hit = hits[active];
      const count = (active+1)+' / '+hits.length+(hits.length===limit?'+':'');
      if (pdfMode) {
        const current = ++revision;
        try {
          await preview.show(hit,hits,scroll);
          if (current===revision && hit===hits[active]) status(count+' · '+hit.page.number+'쪽',hits.length>1);
        } catch {
          if (current!==revision || hit!==hits[active]) return;
          preview.reset();
          showText(pattern(committed,ocr),'PDF 미리보기를 열 수 없어 읽은 본문에서 찾았어요.');
        }
        return;
      }
      previous?.classList.remove('is-current');
      hit.classList.add('is-current');
      status(count,hits.length>1);
      if (scroll) hit.scrollIntoView({block:'center',inline:'nearest'});
    }

    function showText(query, message = '', scroll = true) {
      pdfMode = false;
      hits = markText(content,query);
      if (fallback) {
        const extra = !hits.length && query ? markText(fallback,query) : [];
        fallback.hidden = !extra.length;
        if (extra.length) hits = extra;
      }
      if (hits.length) move(0,scroll);
      else status(message || '일치 항목 없음');
    }

    async function search(scroll = true) {
      const value = input.value.trim();
      if (value === committed) return;
      committed = value;
      onQuery(input.value);
      const ticket = ++revision;
      preview?.reset();
      if (fallback) fallback.hidden = true;
      hits = [];
      active = -1;
      if (!value) {
        markText(content);
        status('');
        return;
      }
      if (!preview) return showText(pattern(value,ocr),'',scroll);
      status('PDF에서 찾는 중…');
      try {
        const matches = await preview.find(pattern(value),pattern(value,true));
        if (ticket!==revision) return;
        hits = matches;
        pdfMode = true;
        const firstPageHit = !scroll && initialPage ? hits.findIndex(hit => hit.page.number===initialPage) : -1;
        if (hits.length) await move(Math.max(0,firstPageHit),scroll || firstPageHit>=0);
        else showText(pattern(value,ocr),'일치 항목 없음',scroll);
      } catch {
        if (ticket===revision) showText(pattern(value,ocr),'PDF 미리보기를 열 수 없어 읽은 본문에서 찾았어요.',scroll);
      }
    }

    input.addEventListener('compositionstart',() => {composing=true;},options);
    input.addEventListener('compositionend',() => {composing=false;search();},options);
    input.addEventListener('input',event => {if (!composing && !event.isComposing) search();},options);
    input.addEventListener('keydown',event => {
      if (event.key !== 'Enter' || composing || event.isComposing || event.keyCode===229 || !hits.length) return;
      event.preventDefault();
      move(active+(event.shiftKey?-1:1));
    },options);
    for (const button of buttons) button.addEventListener('click',() => move(active+Number(button.dataset.findStep)),options);
    if (input.value.trim()) search(false);
    return {
      focus:() => {input.scrollIntoView({block:'nearest'});input.focus({preventScroll:true});},
      destroy:() => {revision++;listeners.abort();preview?.destroy();},
    };
  }

  window.DropDocumentFind = {mount};
})();
