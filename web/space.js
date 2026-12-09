(() => {
  let libraryPromise;
  const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
  class MemorySpace {
    static load(){if(window.THREE)return Promise.resolve();if(!libraryPromise)libraryPromise=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='vendor/three.min.js';script.onload=resolve;script.onerror=reject;document.head.append(script);});return libraryPromise;}
    constructor(host,options){
      this.host=host;this.options=options;this.records=options.records;this.query=options.query||'';this.mode='3d';this.scope=null;this.topic=null;this.selected=null;this.hovered=null;this.dead=false;this.listeners=[];this.history=[];this.points=[];this.lines=[];this.frame=0;this.pointers=new Map();this.rotation={theta:.08,phi:1.23,radius:350};this.target={...this.rotation};
      try{const saved=JSON.parse(localStorage.getItem('dmi.spaceView')||'null');if(saved){this.target={theta:saved.theta??.08,phi:saved.phi??1.23,radius:saved.radius??350};this.rotation={...this.target};this.scope=saved.scope||null;this.topic=saved.topic||null;}}catch{}
      if(this.scope&&!this.records.some(d=>d.category===this.scope)){this.scope=null;this.topic=null;}
      const T=THREE;this.renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});this.renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.8));this.renderer.setClearColor(0x000000,0);this.renderer.outputColorSpace=T.SRGBColorSpace;this.canvas=this.renderer.domElement;this.canvas.className='space-canvas';this.canvas.tabIndex=0;this.canvas.setAttribute('aria-label','드래그로 회전하고 휠로 확대하는 3D 지식 지도. 방향키와 확대 버튼도 사용할 수 있습니다.');host.prepend(this.canvas);this.scene=new T.Scene();this.camera=new T.PerspectiveCamera(43,1,.1,3000);this.scene.add(new T.AmbientLight(0xffffff,2.3));const light=new T.DirectionalLight(0xffffff,2.5);light.position.set(-80,120,160);this.scene.add(light);this.group=new T.Group();this.scene.add(this.group);this.sphere=new T.SphereGeometry(1,20,16);this.ray=new T.Raycaster();this.pointer=new T.Vector2();this.labels=document.createElement('div');this.labels.className='space-labels';host.append(this.labels);
      this.resizeObserver=new ResizeObserver(()=>{this.resize();this.invalidate();});this.resizeObserver.observe(host);this.bind();this.build(false);this.resize();this.invalidate();
    }
    getGroups(){return this.options.groups.filter(g=>this.records.some(d=>d.category===g.id));}
    topicFor(d){const g=this.getGroups().find(g=>g.id===d.category);return d.topic||(g?.topics[(d.kind==='image'||d.kind==='link'||d.kind==='note')?1:0])||'자료';}
    random(value){let n=0;for(const c of value)n=(n*31+c.charCodeAt(0))>>>0;return(n%10000)/10000;}
    positionLeaves(records,center,parentId){const count=Math.min(records.length,this.scope?160:72);records.slice(0,count).forEach((d,i)=>{const fraction=this.random(d.id),angle=i*2.399963+fraction*.5,radius=(this.scope?23:29)+Math.sqrt(i+1)*(this.scope?5:3.6);const p={x:center.x+Math.cos(angle)*radius,y:center.y+Math.sin(angle)*radius*.66,z:center.z+(fraction-.5)*(this.scope?45:40)};this.points.push({id:d.id,kind:'document',record:d,name:d.title,color:this.getGroups().find(g=>g.id===d.category)?.color||'#adb8d5',...p,r:this.topic?3.8:this.scope?3.1:2.9,parent:parentId});this.lines.push({a:parentId,b:d.id,type:'belongs'});});}
    build(fit=true){
      if(this.dead)return;const old=new Map(this.points.map(p=>[p.id,p.mesh?.position.clone()]));this.group.children.slice().forEach(o=>{this.group.remove(o);if(o.geometry!==this.sphere)o.geometry?.dispose();o.material?.dispose();});this.points=[];this.lines=[];this.labels.replaceChildren();const groups=this.getGroups();
      if(!this.scope){
        const centers=[{x:-74,y:42,z:22},{x:85,y:30,z:-26},{x:-75,y:-58,z:-8},{x:78,y:-57,z:39},{x:2,y:15,z:-65}];
        groups.forEach((g,i)=>{
          const angle = i*2.399963;
          const radius = 120+Math.sqrt(i+1)*22;
          const center=centers[i]||{x:Math.cos(angle)*radius,y:Math.sin(angle)*radius*.72,z:(i%3-1)*32};
          const members=this.records.filter(d=>d.category===g.id);
          this.points.push({id:g.id,kind:'group',name:g.name,color:g.color,...center,r:17,count:members.length});
          this.positionLeaves(members,center,g.id);
        });
      }
      else{const g=groups.find(g=>g.id===this.scope);if(!g){this.scope=null;this.topic=null;return this.build(fit);}const records=this.records.filter(d=>d.category===this.scope);if(!this.topic){const topics=[...new Set(records.map(d=>this.topicFor(d)))];topics.forEach((t,i)=>{const center={x:(i-(topics.length-1)/2)*93,y:(i%2)*12,z:(i%2?1:-1)*16};const id='topic:'+t;this.points.push({id,kind:'topic',name:t,color:g.color,...center,r:16,count:records.filter(d=>this.topicFor(d)===t).length});this.positionLeaves(records.filter(d=>this.topicFor(d)===t),center,id);});}else{const docs=records.filter(d=>this.topicFor(d)===this.topic);const n=docs.length;docs.slice(0,160).forEach((d,i)=>{const a=i*2.39996+.4,r=10+Math.sqrt(i+1)*23;this.points.push({id:d.id,kind:'document',record:d,name:d.title,color:g.color,x:Math.cos(a)*r,y:Math.sin(a)*r*.65,z:(this.random(d.id)-.5)*38,r:4});});}}
      const visibleDocs=this.points.filter(p=>p.kind==='document');const linked=new Set();visibleDocs.forEach((p,i)=>{const candidates=visibleDocs.filter((v,j)=>j!==i&&v.record.tags.some(t=>p.record.tags.includes(t))).slice(0,2);candidates.forEach(v=>{const key=[p.id,v.id].sort().join(':');if(!linked.has(key)){linked.add(key);this.lines.push({a:p.id,b:v.id,type:'similar'});}});});
      for(const p of this.points){const color=p.kind==='document'?p.color:p.color;const material=new THREE.MeshStandardMaterial({color,roughness:.75,metalness:0,transparent:true,opacity:p.kind==='document'?.93:.09,depthWrite:p.kind==='document'});const mesh=new THREE.Mesh(this.sphere,material);const end=new THREE.Vector3(p.x,p.y,this.mode==='2d'?0:p.z);mesh.position.copy(old.get(p.id)||end);mesh.scale.setScalar(p.r);mesh.userData.point=p;p.mesh=mesh;p.end=end;this.group.add(mesh);const b=document.createElement('button');b.className='space-node-label'+(p.kind==='document'?' leaf':'');b.type='button';b.dataset.node=p.id;b.textContent=p.name;b.setAttribute('aria-label',p.kind==='document'?p.name+' 열기':p.name+' '+p.count+'개 기록 안으로 들어가기');if(p.kind!=='document'){const small=document.createElement('small');small.textContent=p.count+'개의 기억 · 들어가기';b.append(small);}b.onclick=e=>{e.stopPropagation();this.activate(p);};this.labels.append(b);p.label=b;}
      const byId=new Map(this.points.map(p=>[p.id,p]));this.lines=this.lines.filter(l=>byId.has(l.a)&&byId.has(l.b));for(const l of this.lines){const a=byId.get(l.a),b=byId.get(l.b);const geometry=new THREE.BufferGeometry().setFromPoints([a.end,b.end]);const material=l.type==='similar'?new THREE.LineDashedMaterial({color:'#b0bcde',transparent:true,opacity:.09,dashSize:2,gapSize:2}):new THREE.LineBasicMaterial({color:'#a2afd7',transparent:true,opacity:.2});l.object=new THREE.Line(geometry,material);if(l.type==='similar')l.object.computeLineDistances();this.group.add(l.object);}
      if(fit)this.fit();this.renderBreadcrumb();this.options.onScope(this.scope);this.refreshStyles();this.invalidate();
    }
    fit(){const width=this.host.clientWidth,height=this.host.clientHeight,aspect=width/height;const maxX=Math.max(70,...this.points.map(p=>Math.abs(p.x)+25)),maxY=Math.max(65,...this.points.map(p=>Math.abs(p.y)+25));const radius=Math.max(this.topic?175:this.scope?240:350,Math.max(maxX/aspect,maxY)/Math.tan(43*Math.PI/360)+70);this.target.radius=clamp(radius,130,1100);}
    resize(){if(this.dead)return;const w=this.host.clientWidth,h=this.host.clientHeight;this.renderer.setSize(w,h,false);this.camera.aspect=w/h;this.camera.updateProjectionMatrix();if(!this.lastWidth){this.fit();this.rotation.radius=this.target.radius;}else if(Math.abs(w-this.lastWidth)>100)this.fit();this.lastWidth=w;}
    renderBreadcrumb(){const nav=this.host.querySelector('#space-breadcrumb');if(!nav)return;const g=this.getGroups().find(g=>g.id===this.scope);nav.replaceChildren();const add=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;nav.append(b);};add('모든 기억',()=>this.home());if(g){nav.append(document.createTextNode('›'));add(g.name,()=>this.enter(g.id));}if(this.topic){nav.append(document.createTextNode('›'));add(this.topic,()=>{});}}
    enter(scope,topic=null){if(this.scope===scope&&this.topic===topic)return;this.history.push({scope:this.scope,topic:this.topic,target:{...this.target}});this.scope=scope;this.topic=topic;this.hovered=null;this.selected=null;this.build();this.persist();}
    home(){this.scope=null;this.topic=null;this.history=[];this.target.theta=.08;this.target.phi=1.23;this.selected=null;this.build();this.persist();}
    back(){const old=this.history.pop();if(!old){if(this.topic)this.enter(this.scope);else this.home();return;}this.scope=old.scope;this.topic=old.topic;this.target={...old.target};this.selected=null;this.build(false);this.persist();}
    activate(p){if(p.kind==='group')this.enter(p.id);else if(p.kind==='topic')this.enter(this.scope,p.name);else{this.select(p.id);this.options.onOpen(p.id);}}
    select(value){this.selected=value;this.refreshStyles();this.invalidate();this.persist();}
    search(query){this.query=query;this.refreshStyles();this.invalidate();}
    refreshStyles(){
      const theme=getComputedStyle(this.host);
      const pointAccent=theme.getPropertyValue('--space-selected').trim()||'#5664e8';
      const lineAccent=theme.getPropertyValue('--space-link-active').trim()||'#879adc';
      const lineColor=theme.getPropertyValue('--space-link').trim()||'#b0bcde';
      const match=p=>p.kind!=='document'||!this.query||this.options.match?.(p.record,this.query)||
        (!this.options.match&&[p.name,p.record.body,p.record.tags.join(' ')].join(' ').toLowerCase().includes(this.query.toLowerCase()));
      for(const p of this.points){
        const chosen=p.id===this.selected;
        const dim=!match(p);
        p.mesh.material.color.set(chosen?pointAccent:p.color);
        p.mesh.material.opacity=dim?.1:p.kind==='document'?.93:.09;
        p.dim=dim;
        p.label.classList.toggle('selected',chosen);
        p.label.style.opacity=dim?.25:1;
      }
      for(const l of this.lines){
        const selected=this.selected&&[l.a,l.b].includes(this.selected);
        l.object.material.opacity=l.type==='similar'?(selected?.55:this.topic?.21:.08):(selected?.48:.17);
        l.object.material.color.set(selected?lineAccent:lineColor);
      }
      const matches=this.records.filter(d=>!this.query||this.options.match?.(d,this.query)).length;
      const scopeCount=this.scope?this.records.filter(d=>d.category===this.scope&&(!this.topic||this.topicFor(d)===this.topic)).length:this.records.length;
      const status=this.host.querySelector('#space-status');
      if(status)status.textContent=this.records.length+'개의 기록'+(this.scope?' · 현재 '+scopeCount+'개':'')+(this.query?' · '+matches+'개 일치':'');
    }
    setMode(mode){this.mode=mode;if(mode==='2d'){this.beforeFlat={theta:this.target.theta,phi:this.target.phi};this.target.theta=0;this.target.phi=Math.PI/2;}else{this.target.theta=this.beforeFlat?.theta??.08;this.target.phi=this.beforeFlat?.phi??1.23;}for(const p of this.points)p.end.z=mode==='2d'?0:p.z;this.invalidate();this.persist();}
    zoom(direction){this.target.radius=clamp(this.target.radius*(direction>0?.82:1.22),70,1300);this.invalidate();this.persist();}
    updateRecords(records,groups){
      this.records=records;
      this.options.groups=groups;
      if(this.scope&&!records.some(d=>d.category===this.scope)){this.scope=null;this.topic=null;}
      if(this.topic&&!records.some(d=>d.category===this.scope&&this.topicFor(d)===this.topic))this.topic=null;
      this.build(false);
    }
    persist(){try{localStorage.setItem('dmi.spaceView',JSON.stringify({scope:this.scope,topic:this.topic,theta:this.target.theta,phi:this.target.phi,radius:this.target.radius,selected:this.selected}));}catch{}}
    pick(event){const r=this.canvas.getBoundingClientRect();this.pointer.set((event.clientX-r.left)/r.width*2-1,-(event.clientY-r.top)/r.height*2+1);this.ray.setFromCamera(this.pointer,this.camera);return this.ray.intersectObjects(this.points.map(p=>p.mesh),false)[0]?.object.userData.point;}
    listen(el,name,fn,options){el.addEventListener(name,fn,options);this.listeners.push(()=>el.removeEventListener(name,fn,options));}
    bind(){
      this.listen(this.canvas,'pointerdown',e=>{this.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});this.canvas.setPointerCapture(e.pointerId);this.drag={id:e.pointerId,x:e.clientX,y:e.clientY,startX:e.clientX,startY:e.clientY,moved:false};this.canvas.style.cursor='grabbing';if(this.pointers.size===2){const [a,b]=[...this.pointers.values()];this.pinch=Math.hypot(a.x-b.x,a.y-b.y);}});
      this.listen(this.canvas,'pointermove',e=>{if(this.pointers.has(e.pointerId)){this.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});if(this.pointers.size===2){const [a,b]=[...this.pointers.values()],distance=Math.hypot(a.x-b.x,a.y-b.y);if(this.pinch)this.target.radius=clamp(this.target.radius*this.pinch/Math.max(1,distance),70,1300);this.pinch=distance;this.drag.moved=true;this.invalidate();return;}if(this.drag&&this.drag.id===e.pointerId){const dx=e.clientX-this.drag.x,dy=e.clientY-this.drag.y;if(Math.hypot(e.clientX-this.drag.startX,e.clientY-this.drag.startY)>4)this.drag.moved=true;if(this.mode==='3d'){this.target.theta-=dx*.006;this.target.phi=clamp(this.target.phi-dy*.006,.22,2.85);}this.drag.x=e.clientX;this.drag.y=e.clientY;this.invalidate();return;}}const point=this.pick(e);const value=point?.id||null;if(value!==this.hovered){this.hovered=value;this.invalidate();}this.canvas.style.cursor=point?'pointer':'grab';});
      const end=e=>{this.pointers.delete(e.pointerId);this.pinch=null;if(this.drag?.id===e.pointerId){if(!this.drag.moved){const p=this.pick(e);if(p)this.activate(p);}this.drag=null;this.canvas.style.cursor='grab';this.persist();}};this.listen(this.canvas,'pointerup',end);this.listen(this.canvas,'pointercancel',()=>{this.pointers.clear();this.drag=null;this.pinch=null;});this.listen(this.canvas,'pointerleave',()=>{if(!this.drag){this.hovered=null;this.invalidate();}});
      this.listen(this.canvas,'wheel',e=>{e.preventDefault();this.target.radius=clamp(this.target.radius*Math.exp(e.deltaY*.0012),70,1300);this.invalidate();this.persist();},{passive:false});
      this.listen(this.canvas,'keydown',e=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','-','Home','Escape'].includes(e.key)){e.preventDefault();e.stopPropagation();if(e.key==='ArrowLeft')this.target.theta+=.14;if(e.key==='ArrowRight')this.target.theta-=.14;if(e.key==='ArrowUp')this.target.phi=clamp(this.target.phi-.12,.22,2.85);if(e.key==='ArrowDown')this.target.phi=clamp(this.target.phi+.12,.22,2.85);if(e.key==='+')this.zoom(1);if(e.key==='-')this.zoom(-1);if(e.key==='Home')this.home();if(e.key==='Escape')this.back();this.invalidate();this.persist();}});
      this.listen(this.canvas,'webglcontextlost',e=>{e.preventDefault();const status=this.host.querySelector('#space-status');if(status)status.textContent='그래픽이 잠시 멈췄어요. 기록 목록에서 이어서 볼 수 있어요.';});this.listen(this.canvas,'webglcontextrestored',()=>this.invalidate());
    }
    invalidate(){if(!this.frame&&!this.dead)this.frame=requestAnimationFrame(()=>this.draw());}
    draw(){
      this.frame=0;if(this.dead)return;const reduced=matchMedia('(prefers-reduced-motion:reduce)').matches||document.documentElement.classList.contains('reduce-motion');let moving=false;for(const k of ['theta','phi','radius']){const difference=this.target[k]-this.rotation[k];if(Math.abs(difference)>.0001){this.rotation[k]+=difference*(reduced?1:.13);moving=true;}}
      const{theta,phi,radius}=this.rotation;this.camera.position.set(radius*Math.sin(phi)*Math.sin(theta),radius*Math.cos(phi),radius*Math.sin(phi)*Math.cos(theta));this.camera.lookAt(0,0,0);for(const p of this.points){if(p.mesh.position.distanceToSquared(p.end)>.001){p.mesh.position.lerp(p.end,reduced?1:.13);moving=true;}}
      const map=new Map(this.points.map(p=>[p.id,p]));for(const line of this.lines){const a=map.get(line.a).mesh.position,b=map.get(line.b).mesh.position;const positions=line.object.geometry.attributes.position;positions.setXYZ(0,a.x,a.y,a.z);positions.setXYZ(1,b.x,b.y,b.z);positions.needsUpdate=true;}
      this.renderer.render(this.scene,this.camera);const w=this.host.clientWidth,h=this.host.clientHeight,rects=[];for(const p of [...this.points].sort((a,b)=>(a.kind==='document')-(b.kind==='document'))){const b=p.label;const label=p.kind!=='document'||!!this.scope||this.hovered===p.id||this.selected===p.id;if(!label){b.style.display='none';continue;}const projected=p.mesh.position.clone().project(this.camera);let x=(projected.x+1)*w/2,y=(1-projected.y)*h/2+(p.kind==='document'?20:0);const width=Math.min(w<500?145:190,b.offsetWidth||145),height=p.kind==='document'?28:53;const visible=projected.z>=-1&&projected.z<=1&&x>20&&x<w-20&&y>35&&y<h-65;x=clamp(x,width/2+10,w-width/2-10);const box={left:x-width/2,right:x+width/2,top:y-height/2,bottom:y+height/2};const collision=rects.some(r=>!(box.right+6<r.left||box.left-6>r.right||box.bottom+6<r.top||box.top-6>r.bottom));if(!visible||collision&&p.id!==this.hovered&&p.id!==this.selected){b.style.display='none';continue;}b.style.display='';b.style.left=x+'px';b.style.top=y+'px';rects.push(box);}
      if(moving)this.invalidate();
    }
    destroy(){this.dead=true;cancelAnimationFrame(this.frame);this.resizeObserver.disconnect();this.listeners.forEach(remove=>remove());this.scene.traverse(o=>{if(o.isMesh||o.isLine){if(o.geometry!==this.sphere)o.geometry?.dispose();o.material?.dispose();}});this.sphere.dispose();this.renderer.dispose();this.renderer.forceContextLoss();this.canvas.remove();this.labels.remove();}
  }
  window.DropSpace=MemorySpace;
})();
