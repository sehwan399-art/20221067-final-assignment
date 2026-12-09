(() => {
  let db=null, memory=false;
  const cache={records:new Map(),assets:new Map()};
  // This key is outside the record ID format, so existing databases need no upgrade.
  const categoriesKey = '@drop/categories';
  const semanticKey = id => '@drop/semantic/'+id;
  const previewKey = id => '@drop/preview/'+id;
  function open(){return new Promise(resolve=>{try{const request=indexedDB.open('dropmyinfo-local-v1',1);request.onupgradeneeded=()=>{const d=request.result;d.createObjectStore('records',{keyPath:'id'});d.createObjectStore('assets',{keyPath:'id'});};request.onsuccess=()=>{db=request.result;resolve(true);};request.onerror=()=>{memory=true;resolve(false);};}catch{memory=true;resolve(false);}});}
  function run(store,mode,action){if(memory){return Promise.resolve(action({get:key=>cache[store].get(key),getAll:()=>[...cache[store].values()],put:v=>cache[store].set(v.id,v),delete:key=>cache[store].delete(key)}));}return new Promise((resolve,reject)=>{const t=db.transaction(store,mode),s=t.objectStore(store);let result;let request;try{request=action(s);if(request)request.onsuccess=()=>result=request.result;}catch(e){reject(e);return;}t.oncomplete=()=>resolve(result);t.onerror=()=>reject(t.error||new Error('저장 공간에 기록하지 못했습니다.'));t.onabort=()=>reject(t.error||new Error('저장이 중단되었습니다.'));});}
  async function put(record,blob){if(memory){cache.records.set(record.id,record);if(blob)cache.assets.set(record.id,{id:record.id,blob});return;}return new Promise((resolve,reject)=>{const t=db.transaction(blob?['records','assets']:['records'],'readwrite');t.objectStore('records').put(record);if(blob)t.objectStore('assets').put({id:record.id,blob});t.oncomplete=()=>resolve();t.onerror=()=>reject(t.error);});}
  async function changeRecord(id, action, includeAsset = false) {
    if (memory) {
      return action(cache.records.get(id), record => cache.records.set(id, record), () => {
        cache.records.delete(id);
        cache.assets.delete(id);
        cache.assets.delete(semanticKey(id));
        cache.assets.delete(previewKey(id));
      });
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(includeAsset ? ['records', 'assets'] : ['records'], 'readwrite');
      const records = transaction.objectStore('records');
      const request = records.get(id);
      let result;
      request.onsuccess = () => {
        result = action(request.result, record => records.put(record), () => {
          records.delete(id);
          transaction.objectStore('assets').delete(id);
          transaction.objectStore('assets').delete(semanticKey(id));
          transaction.objectStore('assets').delete(previewKey(id));
        });
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error || new Error('저장이 중단되었습니다.'));
    });
  }

  function patch(id, change) {
    return changeRecord(id, (record, save) => {
      if (!record) return null;
      const updates = typeof change === 'function' ? change(record) : change;
      if (!updates) return null;
      const updated = { ...record, ...updates, updatedAt:Date.now() };
      save(updated);
      return updated;
    });
  }

  function removeTrashed(id, deletedAt) {
    return changeRecord(id, (record, _save, remove) => {
      if (!record?.deletedAt || record.deletedAt !== deletedAt) return false;
      remove();
      return true;
    }, true);
  }

  function getSemanticIndex(id) {
    return run('assets','readonly',store => store.get(semanticKey(id)));
  }

  function saveSemanticIndex(id, index, isCurrent) {
    return saveRecordAsset(id,{...index,id:semanticKey(id)},isCurrent);
  }

  function savePreview(id, blob) {
    return saveRecordAsset(id,{blob,id:previewKey(id)},record=>Boolean(record));
  }

  async function saveRecordAsset(id, entry, isCurrent) {
    if (memory) {
      if (!isCurrent(cache.records.get(id))) return false;
      cache.assets.set(entry.id,entry);
      return true;
    }
    return new Promise((resolve,reject) => {
      const transaction = db.transaction(['records','assets'],'readwrite');
      const record = transaction.objectStore('records').get(id);
      let saved = false;
      record.onsuccess = () => {
        if (!isCurrent(record.result)) return;
        transaction.objectStore('assets').put(entry);
        saved = true;
      };
      transaction.oncomplete = () => resolve(saved);
      transaction.onabort = () => reject(transaction.error || new Error('검색 색인을 저장하지 못했어요.'));
    });
  }

  async function getCategories() {
    return (await run('assets','readonly',store => store.get(categoriesKey)))?.groups ?? DropData.groups;
  }

  async function changeSelected(ids, change, { validateCategories, erase = false } = {}) {
    const selected = [...new Set(ids)];
    const updatedAt = Date.now();
    const update = record => {
      const changes = change(record);
      if (!changes) return null;
      return erase ? record : { ...record,...changes,updatedAt };
    };

    if (memory) {
      const categories = validateCategories ? cache.assets.get(categoriesKey)?.groups ?? DropData.groups : undefined;
      validateCategories?.(categories);
      const records = selected.map(id => update(cache.records.get(id))).filter(Boolean);
      for (const record of records) {
        if (erase) {
          cache.records.delete(record.id);
          cache.assets.delete(record.id);
          cache.assets.delete(semanticKey(record.id));
          cache.assets.delete(previewKey(record.id));
        } else cache.records.set(record.id, record);
      }
      return { records, categories };
    }
    return new Promise((resolve,reject) => {
      const transaction = db.transaction(validateCategories || erase ? ['records','assets'] : 'records','readwrite');
      const records = transaction.objectStore('records');
      const updates = [];
      let categories;
      const cancel = error => {
        reject(error);
        transaction.abort();
      };
      const writeRecords = () => {
        for (const id of selected) {
          const request = records.get(id);
          request.onsuccess = () => {
            try {
              const updated = update(request.result);
              if (!updated) return;
              if (erase) {
                records.delete(updated.id);
                transaction.objectStore('assets').delete(updated.id);
                transaction.objectStore('assets').delete(semanticKey(updated.id));
                transaction.objectStore('assets').delete(previewKey(updated.id));
              } else records.put(updated);
              updates.push(updated);
            } catch (error) { cancel(error); }
          };
        }
      };
      transaction.oncomplete = () => resolve({ records:updates, categories });
      transaction.onabort = () => reject(transaction.error || new Error('선택 자료를 저장하지 못했어요.'));
      if (validateCategories) {
        const saved = transaction.objectStore('assets').get(categoriesKey);
        saved.onsuccess = () => {
          categories = saved.result?.groups ?? DropData.groups;
          try { validateCategories(categories); }
          catch (error) { cancel(error); return; }
          writeRecords();
        };
      } else writeRecords();
    });
  }

  function requireSelection(record, trashed = false) {
    if (!record || record.demo || Boolean(record.deletedAt) !== trashed) {
      throw new Error('선택한 자료의 상태가 바뀌었어요. 자료를 다시 선택해주세요.');
    }
  }

  async function removeSelectedTrashed(targets) {
    const expected = new Map(targets.map(({ id,deletedAt }) => [id,deletedAt]));
    const { records } = await changeSelected(expected.keys(), record => {
      requireSelection(record,true);
      if (record.deletedAt !== expected.get(record.id)) {
        throw new Error('선택한 자료의 상태가 바뀌었어요. 자료를 다시 선택해주세요.');
      }
      return {};
    }, { erase:true });
    return records.map(record => record.id);
  }

  const tagKey = tag => tag.normalize('NFKC').toLowerCase();
  function parseTagChanges(input) {
    const tags = input.split(/[,\n]/).map(tag => tag.trim()).filter(Boolean);
    if (tags.some(tag => tag.length > 100)) throw new Error('태그는 100자까지 입력할 수 있어요.');
    return tags;
  }

  async function editSelected(ids, { category, starred, addTags = '', removeTags = [] }) {
    const additions = parseTagChanges(addTags);
    const removals = new Set(removeTags.map(tagKey));
    if (additions.some(tag => removals.has(tagKey(tag)))) throw new Error('같은 태그를 추가하면서 제거할 수 없어요.');
    const changeTags = additions.length > 0 || removals.size > 0;
    const changePin = typeof starred === 'boolean';
    if (!category && !changeTags && !changePin) throw new Error('변경할 카테고리, 고정 상태 또는 태그를 선택해주세요.');
    const validateCategories = category ? groups => {
      if (category !== 'uncategorized' && !groups.some(group => group.id === category)) {
        throw new Error('카테고리가 변경되었어요. 목록을 다시 확인해주세요.');
      }
    } : undefined;
    return changeSelected(ids, record => {
      requireSelection(record);
      const changes = changePin ? { starred } : {};
      if (category) Object.assign(changes,{ category, categoryManual:true, topic:'' });
      if (!changeTags) return changes;
      const tags = record.tags.filter(tag => !removals.has(tagKey(tag)));
      const keys = new Set(tags.map(tagKey));
      for (const tag of additions) {
        const key = tagKey(tag);
        if (keys.has(key)) continue;
        tags.push(tag);
        keys.add(key);
      }
      if (tags.length > 12) throw new Error('자료 하나에 태그를 최대 12개까지 넣을 수 있어요. 추가할 태그를 줄이거나 기존 태그를 함께 제거해주세요.');
      if (tags.length === record.tags.length && tags.every((tag,index) => tag === record.tags[index])) return changes;
      return { ...changes,tags,tagsManual:true };
    }, { validateCategories });
  }

  async function trashSelected(ids) {
    const deletedAt = Date.now();
    const { records } = await changeSelected(ids, record => {
      requireSelection(record);
      return { deletedAt };
    });
    return records;
  }

  async function restoreSelected(ids, expectedDeletedAt) {
    const { records } = await changeSelected(ids, record => {
      if (expectedDeletedAt !== undefined && record?.deletedAt !== expectedDeletedAt) return null;
      requireSelection(record,true);
      return { deletedAt:null };
    });
    return records;
  }

  async function updateCategories(change, removedId) {
    const unassign = record => record.category === removedId
      ? { ...record, category:'uncategorized', categoryManual:true, topic:'', updatedAt:Date.now() }
      : record;
    if (memory) {
      const groups = change(cache.assets.get(categoriesKey)?.groups ?? DropData.groups);
      cache.assets.set(categoriesKey, { id:categoriesKey, groups });
      if (removedId) {
        for (const record of cache.records.values()) cache.records.set(record.id, unassign(record));
      }
      return groups;
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(removedId ? ['assets','records'] : ['assets'], 'readwrite');
      const assets = transaction.objectStore('assets');
      const request = assets.get(categoriesKey);
      let groups;
      request.onsuccess = () => {
        try { groups = change(request.result?.groups ?? DropData.groups); }
        catch (error) {
          reject(error);
          transaction.abort();
          return;
        }
        assets.put({ id:categoriesKey, groups });
        if (!removedId) return;
        const scan = transaction.objectStore('records').openCursor();
        scan.onsuccess = () => {
          const cursor = scan.result;
          if (!cursor) return;
          const record = cursor.value;
          const updated = unassign(record);
          if (updated !== record) cursor.update(updated);
          cursor.continue();
        };
      };
      transaction.oncomplete = () => resolve(groups);
      transaction.onabort = () => reject(transaction.error || new Error('카테고리를 저장하지 못했어요.'));
    });
  }
  function ext(name){return name.split('.').pop().toLowerCase();}
  function cleanName(name){return name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ').trim()||'이름 없는 기록';}
  function xml(data){return new DOMParser().parseFromString(fflate.strFromU8(data),'application/xml');}
  function descendants(el,name){return [...el.getElementsByTagNameNS('*',name)];}
  function xmlText(el,name='t'){return descendants(el,name).map(n=>n.textContent).join('');}
  async function recognizeCanvas(canvas) {
    try {
      const png = await new Promise(resolve => canvas.toBlob(resolve,'image/png'));
      if (!png) return '';
      const response = await fetch('/api/local/ocr',{ method:'POST',body:png,signal:AbortSignal.timeout(33000) });
      if (!response.ok) return '';
      const { text } = await response.json();
      return typeof text === 'string' ? text.trim().slice(0,30000) : '';
    } catch { return ''; }
  }

  async function extractImage(file) {
    const missing = { body:'', location:'원본 보관', warning:'이미지에서 글자를 읽지 못했어요. 원본은 보관했어요.' };
    if (locationProtocol() === 'file:' || typeof createImageBitmap !== 'function') return missing;
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      try {
        if (bitmap.width < 20 || bitmap.height < 20) return missing;
        const scale = Math.min(1,1800/Math.max(bitmap.width,bitmap.height));
        canvas.width = Math.max(1,Math.round(bitmap.width*scale));
        canvas.height = Math.max(1,Math.round(bitmap.height*scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      } finally { bitmap.close(); }
      const text = await recognizeCanvas(canvas);
      return text ? { body:text,location:'이미지 글자 · 로컬 OCR',ocr:true } : missing;
    } catch { return missing; }
  }

  async function readPdfPageImage(page) {
    const size = page.getViewport({ scale:1 });
    const viewport = page.getViewport({ scale:1800/Math.max(size.width,size.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    try {
      await page.render({ canvasContext:canvas.getContext('2d'),viewport,background:'#fff' }).promise;
      return await recognizeCanvas(canvas);
    } catch { return ''; }
    finally { canvas.width = canvas.height = 0; }
  }

  async function openPdf(bytes) {
    const pdfjs = await import('./vendor/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs',locationHref()).href;
    return {api:pdfjs,task:pdfjs.getDocument({data:bytes,isEvalSupported:false,useSystemFonts:true})};
  }

  async function extractPdf(bytes) {
    if (locationProtocol() === 'file:') return {body:'',location:'원본 보관',warning:'PDF 본문 읽기는 로컬 서버 또는 Docker에서 사용할 수 있어요.'};
    const {task} = await openPdf(bytes);
    let pdf;
    try {
      pdf = await task.promise;
      const pages = [];
      let attempts = 0;
      let ocr = false;
      let partial = pdf.numPages > 80;
      let characters = 0;
      for (let i=1;i<=Math.min(pdf.numPages,80);i++) {
        const page = await pdf.getPage(i);
        try {
          const text = await page.getTextContent();
          let content = text.items.map(item => item.str+(item.hasEOL?'\n':' ')).join('').trim();
          if (!content && attempts < 4) {
            attempts++;
            content = await readPdfPageImage(page);
            ocr ||= Boolean(content);
          }
          if (content) {
            pages.push('## '+i+'페이지\n\n'+content);
            characters += content.length;
          } else partial = true;
          if (characters >= 300000 && i < pdf.numPages) {
            partial = true;
            break;
          }
        } finally { page.cleanup(); }
      }
      const location = pdf.numPages+'페이지'+(ocr?' · 로컬 OCR':'');
      const body = pages.join('\n\n');
      if (!body) return { body:'',location,warning:'PDF에 추출할 텍스트가 없고 로컬 OCR에서도 글자를 읽지 못했어요. 원본은 보관했어요.' };
      return { body:body.slice(0,300000),location,ocr,partial:partial || body.length>300000 };
    } finally { await (pdf ? pdf.destroy() : task.destroy()).catch(() => {}); }
  }

  const officeLegacy = new Set(['ppt','pps','ppsx','odp','doc','rtf','xls','ods','hwp']);
  const convertedImages = new Set(['heic','heif','tif','tiff']);
  const readerErrors = {
    file_protected:'암호 또는 배포용 보안이 걸린 문서예요. 원본은 보관했어요.',
    file_too_complex:'변환하기에 문서가 너무 커요. 원본은 보관했어요.',
    file_busy:'다른 파일을 읽고 있어요. 잠시 후 다시 읽어주세요.',
    file_timeout:'본문을 읽는 시간이 초과됐어요. 원본은 보관했어요.',
    file_no_text:'문서에서 읽을 수 있는 글자를 찾지 못했어요. 원본은 보관했어요.',
  };

  async function convertFile(file, extension) {
    if (locationProtocol()==='file:') throw new Error('이 형식은 Docker로 실행하면 내용을 읽을 수 있어요.');
    let response;
    try {
      response = await fetch('/api/local/file',{
        method:'POST', headers:{'Content-Type':'application/octet-stream','X-Drop-Extension':extension},
        body:file, signal:AbortSignal.timeout(65000),
      });
    } catch { throw new Error('문서 읽기 서비스에 연결하지 못했어요. 원본은 보관했어요.'); }
    if (!response.ok) {
      const {error} = await response.json().catch(()=>({}));
      throw new Error(readerErrors[error] || '이 문서의 본문을 읽지 못했어요. 원본은 보관했어요.');
    }
    const type = response.headers.get('content-type')?.split(';')[0];
    if (type === 'multipart/form-data') {
      const parts = await response.formData();
      const preview = parts.get('preview');
      const metadata = JSON.parse(parts.get('metadata'));
      if (preview instanceof Blob && preview.type==='application/pdf' && typeof metadata?.body==='string') {
        return {...metadata,preview};
      }
      throw new Error('한글 미리보기를 열지 못했어요. 원본은 보관했어요.');
    }
    if (type === 'application/json') return response.json();
    if (type === 'application/pdf' || type === 'image/jpeg' ||
        type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return response.blob();
    throw new Error('읽은 문서의 형식을 확인하지 못했어요. 원본은 보관했어요.');
  }

  async function extractPdfPreview(preview) {
    try {
      const result = await extractPdf(new Uint8Array(await preview.arrayBuffer()));
      return {...result,preview,location:'PDF 변환본 · '+result.location};
    } catch {
      return {body:'',preview,location:'PDF 변환본',warning:'미리보기를 만들었어요. 검색할 글자는 읽지 못했어요.'};
    }
  }

  async function extractConverted(file,extension) {
    const converted = await convertFile(file,extension);
    if (!(converted instanceof Blob)) {
      if (!converted.body && converted.preview) return extractPdfPreview(converted.preview);
      if (converted.previewError) converted.warning='본문은 읽었지만 사진과 페이지 배치를 보여주는 미리보기를 만들지 못했어요.';
      return converted;
    }
    if (converted.type === 'application/pdf') return extractPdfPreview(converted);
    if (converted.type === 'image/jpeg') return {...await extractImage(converted),preview:converted};
    return extract(new File([converted],'converted.xlsx',{type:converted.type}));
  }

  function decodeText(raw) {
    const bom = new Uint8Array(raw,0,Math.min(2,raw.byteLength));
    if (bom[0]===0xff && bom[1]===0xfe) return new TextDecoder('utf-16le').decode(raw);
    if (bom[0]===0xfe && bom[1]===0xff) return new TextDecoder('utf-16be').decode(raw);
    try { return new TextDecoder('utf-8',{fatal:true}).decode(raw); }
    catch { return new TextDecoder('euc-kr').decode(raw); }
  }

  async function extract(file){
    const extension=ext(file.name);
    if (officeLegacy.has(extension) || convertedImages.has(extension)) return extractConverted(file,extension);
    if (['png','jpg','jpeg','webp','gif','bmp','avif'].includes(extension) ||
        /^image\/(?:png|jpeg|webp|gif|bmp|avif)$/.test(file.type)) return extractImage(file);
    const raw=await file.arrayBuffer();const bytes=new Uint8Array(raw);let body='',location='',table=null,partial=false;
    if(['txt','md','markdown','csv','tsv','json','html','htm','log','url','srt','vtt'].includes(extension)||file.type.startsWith('text/')){
      body=decodeText(raw);
      if(['html','htm'].includes(extension)){const dom=new DOMParser().parseFromString(body,'text/html');dom.querySelectorAll('script,style,noscript,iframe').forEach(n=>n.remove());body=dom.body.textContent||'';}
      if(['csv','tsv'].includes(extension)){table=parseDelimited(body,extension==='tsv'?'\t':',');location='첫 번째 시트';}else location='본문';
    }else if(['docx','pptx','xlsx','hwpx','odt'].includes(extension)){
      let total=0;const content=fflate.unzipSync(bytes,{filter:f=>{const safe=/(word\/document\.xml|ppt\/slides\/slide\d+\.xml|ppt\/notesSlides\/notesSlide\d+\.xml|xl\/worksheets\/sheet\d+\.xml|xl\/sharedStrings\.xml|xl\/workbook\.xml|Contents\/section\d+\.xml|content\.xml)$/.test(f.name);if(safe){total+=f.originalSize;if(f.originalSize>10*1024*1024||total>35*1024*1024)throw new Error('문서가 커서 본문 읽기를 중단했습니다. 원본은 보관되어 있어요.');}return safe;}});
      if(extension==='docx'){const entry=content['word/document.xml'];if(entry)body=descendants(xml(entry),'p').map(p=>xmlText(p)).join('\n\n');location='문단별 본문';}
      if(extension==='hwpx'){const names=Object.keys(content).filter(n=>/Contents\/section\d+\.xml$/.test(n)).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));body=names.map(n=>descendants(xml(content[n]),'p').map(p=>xmlText(p)).filter(Boolean).join('\n\n')).join('\n\n');location='한글 문서 본문';}
      if(extension==='pptx'){const names=Object.keys(content).filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));body=names.map((n,i)=>'## '+(i+1)+'번 슬라이드\n\n'+descendants(xml(content[n]),'p').map(p=>xmlText(p)).join('\n')).join('\n\n');location=names.length+'개 슬라이드';}
      if(extension==='odt'){const entry=content['content.xml'];if(entry)body=descendants(xml(entry),'p').map(p=>p.textContent).join('\n\n');location='문단별 본문';}
      if(extension==='xlsx'){
        const shared=content['xl/sharedStrings.xml']?descendants(xml(content['xl/sharedStrings.xml']),'si').map(s=>xmlText(s)):[];
        const sheets=content['xl/workbook.xml']?descendants(xml(content['xl/workbook.xml']),'sheet').map(n=>n.getAttribute('name')):[];
        const names=Object.keys(content).filter(n=>/^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
        body=names.map((n,index)=>{const rows=descendants(xml(content[n]),'row').map(row=>descendants(row,'c').map(c=>{const v=descendants(c,'v')[0]?.textContent||xmlText(c);return c.getAttribute('t')==='s'?(shared[+v]||''):v;}));if(!table)table=rows.slice(0,101);return '## '+(sheets[index]||'시트 '+(index+1))+'\n\n'+rows.map(r=>r.join(' | ')).join('\n');}).join('\n\n');location=sheets.join(' · ')||'시트 본문';
      }
    }else if(extension==='pdf'||file.type==='application/pdf')return extractPdf(bytes);
    if(body.length>300000){body=body.slice(0,300000);partial=true;}
    const result = {body:body.trim(),location,table,partial};
    if (['pptx','hwpx'].includes(extension) && locationProtocol()!=='file:') {
      try {
        if (!result.body) return await extractConverted(file,extension);
        const preview = await convertFile(file,extension);
        if (preview.type === 'application/pdf') result.preview=preview;
      } catch (error) {
        if (!result.body) throw error;
        if (extension==='hwpx') result.warning='본문은 읽었지만 사진과 페이지 배치를 보여주는 미리보기를 만들지 못했어요.';
      }
    }
    return result;
  }
  function locationProtocol(){return window.location.protocol;}
  function locationHref(){return window.location.href;}
  function parseDelimited(text,separator){const rows=[];let row=[],cell='',quoted=false;for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(c===separator&&!quoted){row.push(cell);cell='';}else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell='';if(rows.length>=1000)break;}else cell+=c;}if(cell||row.length){row.push(cell);rows.push(row);}return rows;}
  function classify(text, kind, groups = DropData.groups) {
    const value = text.toLowerCase();
    const rules = {
      brand:/브랜드|디자인|패키지|타이포|색상|무드보드|branding|design/g,
      work:/회의|견적|프로젝트|사업|기획|계약|업무|보고서|회사|meeting/g,
      learn:/학교|강의|시험|과제|리서치|학습|연구|실습|논문|study/g,
      life:/여행|일상|취향|생활|보증|예약|카페|레시피|일기|공간/g,
    };
    let category = 'uncategorized';
    let customMatch = null;
    let best = 0;
    for (const group of groups) {
      const seed = DropData.groups.find(item => item.id === group.id && item.name === group.name);
      if (!seed) {
        if (value.includes(group.name.toLowerCase()) && group.name.length > (customMatch?.name.length || 0)) customMatch = group;
        continue;
      }
      const score = (value.match(rules[group.id]) || []).length;
      if (score > best) {
        best = score;
        category = group.id;
      }
    }
    const vocabulary = ['브랜드','디자인','패키지','기획','프로젝트','회의록','견적서','여행','공간','학교','과제','강의','리서치','아이디어','AI','검색','일정','레시피','생활'];
    const tags = vocabulary.filter(tag => value.includes(tag.toLowerCase())).slice(0,4);
    return { category:customMatch?.id || category, tags:tags.length ? tags : [{image:'사진',note:'메모',link:'링크',sheet:'시트',presentation:'발표자료',document:'문서'}[kind] || '기록'] };
  }
  function kindOf(file){const e=ext(file.name);if(file.type.startsWith('image/')||['png','jpg','jpeg','webp','gif','heic','heif','bmp','avif','tif','tiff'].includes(e))return'image';if(['xlsx','xls','csv','tsv','ods'].includes(e))return'sheet';if(['pptx','ppt','pps','ppsx','odp'].includes(e))return'presentation';if(['txt','md','markdown','log','json','srt','vtt'].includes(e))return'note';if(['url','webloc'].includes(e))return'link';return'document';}
  function excerpt(body){return body.split(/\n+/).map(s=>s.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim()).filter(s=>s.length>14).slice(0,3);}
  window.DropStore={open,all:()=>run('records','readonly',s=>s.getAll()),get:id=>run('records','readonly',s=>s.get(id)),asset:async id=>(await run('assets','readonly',s=>s.get(id)))?.blob,preview:async id=>(await run('assets','readonly',s=>s.get(previewKey(id))))?.blob,savePreview,put,patch,removeTrashed,removeSelectedTrashed,getCategories,updateCategories,editSelected,tagKey,trashSelected,restoreSelected,openPdf,extract,kindOf,classify,excerpt,cleanName,parseDelimited,getSemanticIndex,saveSemanticIndex,isPersistent:()=>!memory};
})();
