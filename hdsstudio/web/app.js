/* HDS Studio frontend v0.4 — renders Frames pushed by hdsstudio.server over WebSocket, sends commands back.
   Features: live view, device-synced controls, measurements (+stats, selectable), cursors, hover readout,
   FFT, MATH (CH1±CH2, ×), REF (R1–R4), LOGGER (CSV), CSV/PNG export, SCPI console, DMM. */
'use strict';
/* ===== constants (manual + jar PublicM; HDS242 timebase list starts at 5 ns) ===== */
const VDIV_1X=[0.01,0.02,0.05,0.1,0.2,0.5,1,2,5,10];
const NICE=[1e-3,2e-3,5e-3,1e-2,2e-2,5e-2,.1,.2,.5,1,2,5,10,20,50,100,200,500,1000];
const TDIV=[5e-9,1e-8,2e-8,5e-8,1e-7,2e-7,5e-7,1e-6,2e-6,5e-6,1e-5,2e-5,5e-5,1e-4,2e-4,5e-4,1e-3,2e-3,5e-3,1e-2,2e-2,5e-2,.1,.2,.5,1,2,5,10,20,50,100,200,500,1000];
const XDIV=12,YDIV=8,PL=36,PR=36,PT=24,PB=12,CODES_PER_DIV=25;
const si=(v,u='')=>{if(v==null||!isFinite(v))return '—';if(v===0)return '0 '+u;const a=Math.abs(v);const p=[[1e9,'G'],[1e6,'M'],[1e3,'k'],[1,''],[1e-3,'m'],[1e-6,'μ'],[1e-9,'n'],[1e-12,'p']].find(x=>a>=x[0]*0.9999)||[1e-12,'p'];
  const n=v/p[0];return (Math.abs(n)>=100?n.toFixed(0):Math.abs(n)>=10?n.toFixed(1):n.toFixed(2))+' '+p[1]+u;};
const nearestIdx=(arr,v)=>arr.reduce((b,x,i)=>Math.abs(x-v)<Math.abs(arr[b]-v)?i:b,0);
const parseNum=s=>{const m=String(s??'').match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/i);if(!m)return NaN;let v=parseFloat(m[0]);const r=String(s).slice(m.index+m[0].length).trim();
  const pre=r[0];if(pre==='m')v*=1e-3;else if(pre==='u'||pre==='μ'||pre==='μ')v*=1e-6;else if(pre==='n')v*=1e-9;else if(pre==='k'||pre==='K')v*=1e3;else if(pre==='M'&&/^MS\/s/i.test(r))v*=1e6;return v;};
const download=(name,blob)=>{const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);};
const stamp=()=>new Date().toISOString().replace(/[:T]/g,'-').slice(0,19);
const $=id=>document.getElementById(id);

function savedMeasurements(){const allowed=['Vpp','Vmax','Vmin','Vavg','Vrms','Freq','Period','Duty+','Rise','Fall','+Width','-Width'];
 try{const data=JSON.parse(localStorage.getItem('hds-meas')||'null');if(Array.isArray(data)){const valid=[...new Set(data.filter(v=>allowed.includes(v)))].slice(0,10);if(valid.length)return valid;}}catch{}
 return allowed.slice(0,8);
}
/* ===== state ===== */
const st={conn:'connecting',transport:'',pcAutoSafe:false,capabilities:null,idn:null,running:true,tdiv:14,hpos:0,sel:0,activeTrace:'CH1',
  ch:[{on:true,vdiv:1,off:0,coup:'DC',probe:10,inv:false,color:'#f5d20a',name:'CH1'},
      {on:true,vdiv:1,off:0,coup:'DC',probe:1,inv:false,color:'#19c3ff',name:'CH2'}],
  trig:{src:0,slope:'rise',level:0,mode:'Auto',coup:'DC'},trigMem:[{level:0,slope:'rise'},{level:0,slope:'rise'}],acq:{mode:'Sample',avg:16,depth:'8K'},disp:{persist:0,dots:false},
  cur:{mode:'off',last:'x',src:0,x1:.35,x2:.65,x3:.2,x4:.8,ids:[1,2],pair:[1,2],y1:1,y2:-1,y3:2,y4:-2,yids:[1,2],ypair:[1,2],link:false,legend:localStorage.getItem('hds-cur-legend')||'tr'},fps:0,errors:0,alive:true,hover:null,
  math:{mode:'off',vdiv:null,off:-2},refs:[],
  meas:{items:savedMeasurements(),stats:false,hist:[{},{}]},
  logger:{on:false,src:'CH1',item:'Vrms',interval:1000,rows:[],timer:null}};
const MEAS_ALL=['Vpp','Vmax','Vmin','Vavg','Vrms','Freq','Period','Duty+','Rise','Fall','+Width','-Width'];
const MU={Vpp:'V',Vmax:'V',Vmin:'V',Vavg:'V',Vrms:'V',Freq:'Hz',Period:'s',Rise:'s',Fall:'s','+Width':'s','-Width':'s'};
let frame=null,persistBuf=[],headSig='',holdSyncUntil=0,ws=null,reqId=0,lastMeasVals=[null,null],lastDmm=NaN;const pending=new Map();
const probePending=[false,false];
const pcInverted=[false,false];
let plotDirty=true,measDirty=true;
function markDirty(withMeas=false){plotDirty=true;if(withMeas)measDirty=true;}
function applyPCInversion(){if(!frame)return;
 frame.rawData=frame.rawData||frame.data;
 frame.data=frame.rawData.map((a,i)=>pcInverted[Number(frame.names[i].slice(2))-1]?Float32Array.from(a,v=>-v):a);
 frame.pcInverted=frame.names.map(n=>pcInverted[Number(n.slice(2))-1]);
 markDirty(true);
}

const offsetPreviews=[null,null];
function offsetPreview(k){const p=offsetPreviews[k];if(!p)return null;if(performance.now()>p.deadline){offsetPreviews[k]=null;return null;}return p;}

let triggerGrab=null,triggerLevelPending=false,triggerModePending=false;
let receivedFrameAt=-Infinity,lastStatsFrameKey=null,lastDmmAt=-Infinity;
function rejectPendingRequests(message){
 clearTimeout(timebaseTimer);timebaseQueued=null;offsetPreviews.fill(null);channelControls.cancel();
 for(const p of pending.values()){clearTimeout(p.timer);p.rej(new Error(message));}pending.clear();
 lastDmm=NaN;lastDmmAt=-Infinity;lastMeasVals=[null,null];
}
function resetTransportDisplay(){if(displayFrozen){latestLivePacket=null;return;}frame=null;latestLivePacket=null;persistBuf=[];headSig='';receivedFrameAt=-Infinity;lastStatsFrameKey=null;st.meas.hist=[{},{}];markDirty(true);}


// A shared queue serializes instrument setters; only the latest unsent value for
// each parameter key survives a burst. It never resends a failed command.
let timebaseSending=false,timebaseQueued=null,timebaseTimer=null;
const channelControls=new HDSLatestControls(async(cmd,args)=>{
 const k=(args.ch||1)-1,p=cmd==='set_offset'?offsetPreviews[k]:null;
 try{const result=await send(cmd,args);if(p&&offsetPreviews[k]===p)p.deadline=performance.now()+3000;return result;}
 catch(e){offsetPreviews.fill(null);throw e;}
},{
 onChange:()=>{timebaseSending=channelControls.has('timebase');timebaseQueued=channelControls.target('timebase')?.args.value??null;
  triggerLevelPending=channelControls.has('trig:level');
  if(frame&&!replayActive){holdSyncUntil=0;syncFromHead(frame.head);}else renderControlPending();
  markDirty(false);},
 onError:error=>err(error)
});
function queueTimebase(value){channelControls.put('timebase','set_timebase',{value});}
function flushTimebase(){return channelControls.drain();}
function renderControlPending(){
 const label=HDSI18n.language==='en'?'Waiting for device confirmation':'\u7b49\u5f85\u4eea\u5668\u786e\u8ba4';
 for(const [selector,key] of [['#timebaseValue','timebase'],['#horizontalPosition','horizontal']]){const el=document.querySelector(selector);if(el){el.classList.toggle('control-pending',channelControls.has(key));el.setAttribute('aria-busy',String(channelControls.has(key)));}}
 for(const k of [0,1])for(const kind of ['scale','offset']){const el=document.querySelector(`[data-channel-wheel="${kind}"][data-channel="${k}"]`);if(el){el.classList.toggle('control-pending',channelControls.has(kind+':'+k));el.setAttribute('aria-busy',String(channelControls.has(kind+':'+k)));}}
 const any=channelControls.active?.epoch===channelControls.epoch||channelControls.waiting.size>0;
 let el=$('controlPending');if(!el){el=document.createElement('div');el.id='controlPending';el.setAttribute('role','status');document.body.appendChild(el);}el.hidden=!any;el.textContent=label;
}
/* ===== websocket ===== */
function notifyView(){const active=document.querySelector('#wsTabs button.active')?.dataset.ws||'scope';if(ws&&ws.readyState===1)send('set_view',{value:active,logger_scope:Boolean(st.logger.on&&st.logger.src!=='DMM')}).catch(()=>{});}
function connect(){const url=(location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws';const socket=new WebSocket(url);ws=socket;socket.binaryType='arraybuffer';
 socket.onopen=()=>{if(ws!==socket)return;st.conn='open';connPill();notifyView();};
 socket.onclose=()=>{if(ws!==socket)return;st.conn='closed';st.alive=false;rejectPendingRequests('Connection closed; pending commands were cancelled');if(!replayActive)resetTransportDisplay();connPill();setTimeout(connect,1500);};
 socket.onerror=()=>{if(ws===socket){st.conn='error';connPill();}};
 socket.onmessage=e=>{if(ws!==socket)return;try{if(typeof e.data==='string')onJson(JSON.parse(e.data));else onFrame(e.data);}catch(error){err(error);}};
}
function send(cmd,extra={}){
 if(typeof cmd!=='string')return Promise.reject(new Error('Invalid command'));
 if((replayActive||displayFrozen)&&!['status','hello','stream','set_view'].includes(cmd))return Promise.reject(new Error(HDSI18n.language==='en'?'Return to live view before controlling the instrument':'\u8bf7\u5148\u8fd4\u56de\u5b9e\u65f6\u89c6\u56fe\u518d\u63a7\u5236\u8bbe\u5907'));
 if(!ws||ws.readyState!==1)return Promise.reject(new Error('Backend not connected'));
 const id=++reqId;
 if(!['set_timebase','set_probe','set_scale','set_offset','set_h_offset','set_display','set_coupling','set_mem_depth','set_acquire_mode','set_trigger_coupling','set_trigger_slope','set_trigger_level','set_trigger_channel','set_view'].includes(cmd)&&(cmd.startsWith('set_')||['autoset','run','stop','single'].includes(cmd)))holdSyncUntil=performance.now()+700;
 return new Promise((res,rej)=>{const timer=setTimeout(()=>{if(pending.delete(id))rej(new Error('Timeout '+cmd));},cmd==='autoset'?45000:cmd.startsWith('set_')?20000:8000);pending.set(id,{res,rej,timer});
  try{ws.send(JSON.stringify({id,cmd,...extra}));}catch(e){clearTimeout(timer);pending.delete(id);rej(e);}
 });
}
function onJson(m){if(m.type==='hello'){st.idn=m.idn;st.transport=m.transport;st.capabilities=m.capabilities||null;st.pcAutoSafe=m.pc_auto_safe===true;$('btnAuto').disabled=!st.pcAutoSafe;$('btnAuto').title=st.pcAutoSafe?'Native instrument AUTO (:AUTOset ON)':(st.capabilities?.reasons?.native_auto?.[HDSI18n.language==='en'?'en':'zh']||'Native AUTO not verified for this device');$('ver').textContent='v'+m.version;connPill();rail();}
  else if(m.type==='status'){st.fps=m.fps;st.errors=m.errors;st.alive=m.alive!==false;status();connPill();}
  else if(m.type==='reply'||m.type==='error'){const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.type==='reply'?p.res(m.result):p.rej(new Error(m.message));}if(m.type==='error'&&!p)termLine('err','! '+(m.where?m.where+': ':'')+m.message);}}
let replayActive=false,latestLivePacket=null,displayFrozen=false;
function onFrame(buf,fromReplay=false){if(!fromReplay){latestLivePacket=buf;if(replayActive||displayFrozen)return;}const dv=new DataView(buf),ml=dv.getUint32(0,true),meta=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,4,ml)));let off=4+ml;const data=[],names=[];
  for(const t of meta.traces){data.push(new Float32Array(buf.slice(off,off+t.n*4)));names.push(t.name);off+=t.n*4;}
  if(!fromReplay&&frame&&!replayActive&&meta.t<frame.t)return;
  const newSig=JSON.stringify([meta.dt,meta.t0,meta.traces.map(t=>[t.name,t.n]),meta.head.channels.map(c=>[c.name,c.display,c.vdiv,c.offset_div,c.inverse])]);if(frame&&frame._scaleSig!==newSig)persistBuf=[];
  const N=Math.max(...meta.traces.map(t=>t.n),0);frame={N,t:meta.t,dt:meta.dt,t0:meta.t0,T:meta.dt*Math.max(N,1),data,names,head:meta.head,clip:meta.traces.map(t=>t.clip)};
  frame._scaleSig=newSig;applyPCInversion();receivedFrameAt=performance.now();
  if(!fromReplay)for(const c of meta.head.channels){const k=c.index-1,p=offsetPreviews[k];if(p&&Math.abs(c.offset_div-p.value)<.021)offsetPreviews[k]=null;}
  if(st.disp.persist&&!fromReplay&&!/stop/i.test(meta.head.runstatus||'')){
    if(!persistBuf.length||persistBuf[persistBuf.length-1].t!==meta.t)persistBuf.push({t:meta.t,at:receivedFrameAt,data:frame.data,names:[...names]});
    if(persistBuf.length>120)persistBuf.shift();
  }
  if(fromReplay||(performance.now()>holdSyncUntil&&!horizontalDrag))syncFromHead(meta.head);setRunBtn();markDirty(true);}
function syncFromHead(h){for(const c of h.channels){const k=c.index-1;if(!st.ch[k])continue;const scaleTarget=channelControls.target('scale:'+k),offsetTarget=channelControls.target('offset:'+k),dispTarget=channelControls.target('display:'+k),coupTarget=channelControls.target('coupling:'+k);
 Object.assign(st.ch[k],{on:dispTarget?dispTarget.args.value:c.display,vdiv:scaleTarget?scaleTarget.args.value:c.vdiv,off:(typeof traceDrag!=='undefined'&&traceDrag?.id===c.name&&traceDrag.moved)?st.ch[k].off:(offsetPreview(k)?.value??(offsetTarget?offsetTarget.args.value/CODES_PER_DIV:c.offset_div)),coup:coupTarget?coupTarget.args.value:c.coupling,probe:c.probe,inv:pcInverted[k]});}

  if(!timebaseSending&&timebaseQueued===null)st.tdiv=nearestIdx(TDIV,h.timebase);st.hpos=channelControls.target('horizontal')?.args.value??(h.hoffset||0);st.running=!/stop/i.test(h.runstatus||'');
  const it=(h.trig&&h.trig.items)||{};
  const trigChanTarget=channelControls.target('trig:channel'),trigSlopeTarget=channelControls.target('trig:slope'),trigCoupTarget=channelControls.target('trig:coup');
  if(trigChanTarget){st.trig.src=trigChanTarget.args.ch-1;st.trig.slope=trigChanTarget.args.slope==='FALL'?'fall':'rise';st.trig.level=trigChanTarget.args.level;}
  else{if(it.channel)st.trig.src=/2/.test(it.channel)?1:0;if(trigSlopeTarget)st.trig.slope=trigSlopeTarget.args.value==='FALL'?'fall':'rise';else if(it.edge)st.trig.slope=/fall/i.test(it.edge)?'fall':'rise';if(it.level!=null&&!triggerGrab&&!triggerLevelPending){const lv=parseNum(it.level);if(isFinite(lv))st.trig.level=lv;}}
  const sweep=h.trig&&(h.trig.sweep||it.sweep);if(sweep&&!triggerModePending)st.trig.mode=({auto:'Auto',norm:'Normal',normal:'Normal',sing:'Single',single:'Single'})[String(sweep).toLowerCase()]||st.trig.mode;
  if(trigCoupTarget)st.trig.coup=trigCoupTarget.args.value;else if(it.coupling)st.trig.coup=/ac/i.test(it.coupling)?'AC':'DC';
  st.trigMem[st.trig.src]={level:st.trig.level,slope:st.trig.slope};
  const acqTarget=channelControls.target('acq');st.acq.mode=acqTarget?(acqTarget.args.value==='PEAK'?'Peak':'Sample'):(/peak/i.test(h.acq_type)?'Peak':'Sample');
  const depthTarget=channelControls.target('depth');if(depthTarget)st.acq.depth=depthTarget.args.value;else if(h.depmem)st.acq.depth=String(h.depmem).toUpperCase();
  const sig=JSON.stringify([st.ch,st.tdiv,st.hpos,st.running,st.trig,st.acq]);if(sig!==headSig){headSig=sig;rail();setRunBtn();markDirty(true);}renderControlPending();}
function connPill(){
 const el=$('conn'),t=$('connTxt'),en=HDSI18n.language==='en';
 if(st.conn!=='open'){el.className='conn '+(st.conn==='connecting'?'':'bad');t.textContent=st.conn==='connecting'?(en?'Connecting to backend...':'正在连接后端...'):(en?'Backend disconnected':'后端未连接');return;}
 if(st.transport==='offline'){el.className='conn offline';t.textContent=en?'Offline library':'离线文件库';return;}
 if(st.transport==='sim'){el.className='conn '+(st.alive?'sim':'bad');t.textContent=st.alive?(en?'Simulated (SIM)':'模拟器运行中 (SIM)'):(en?'Simulator stopped':'模拟已停止');return;}
 const connected=st.alive&&(st.transport==='usb'||st.transport.startsWith('lan'));
 el.className='conn '+(connected?'ok':'bad');
 t.textContent=connected?(st.transport==='usb'?(en?'USB connected':'USB 已连接'):(en?'LAN connected':'LAN 已连接')):(en?'Device disconnected':'设备未连接');
}
/* ===== measurements ===== */
function measure(a,dt){if(a.length<2||!(dt>0))return Object.fromEntries(MEAS_ALL.map(k=>[k,null]));const n=a.length;let mx=-1e9,mn=1e9,sum=0,sq=0;for(let i=0;i<n;i++){const v=a[i];if(v>mx)mx=v;if(v<mn)mn=v;sum+=v;sq+=v*v;}
  const avg=sum/n,mid=(mx+mn)/2,amp=mx-mn,lo=mn+amp*.1,hi=mn+amp*.9,rises=[],falls=[];let above=0;
  for(let i=1;i<n;i++){if(a[i]>mid)above++;if(a[i-1]<mid&&a[i]>=mid)rises.push(i-1+(mid-a[i-1])/(a[i]-a[i-1]));else if(a[i-1]>=mid&&a[i]<mid)falls.push(i-1+(a[i-1]-mid)/(a[i-1]-a[i]));}
  const per=rises.length>=2?(rises[rises.length-1]-rises[0])/(rises.length-1)*dt:null;
  const avgOf=arr=>arr.length?arr.reduce((s,x)=>s+x,0)/arr.length*dt:null;
  const pw=avgOf(rises.map(r=>{const f=falls.find(x=>x>r);return f==null?null:f-r;}).filter(x=>x!=null));
  const nw=avgOf(falls.map(f=>{const r=rises.find(x=>x>f);return r==null?null:r-f;}).filter(x=>x!=null));
  const edge=(xs,up)=>{if(amp<1e-9)return null;for(const x of xs){let i=Math.floor(x),j=Math.ceil(x);const t1=up?lo:hi,t2=up?hi:lo;   // first COMPLETE 10–90% edge
    while(i>0&&(up?a[i]>t1:a[i]<t1))i--;while(j<n-1&&(up?a[j]<t2:a[j]>t2))j++;if(i<=0||j>=n-1)continue;
    const fi=i+(t1-a[i])/(a[i+1]-a[i]||1e-12),fj=j-1+(t2-a[j-1])/(a[j]-a[j-1]||1e-12);return (fj-fi)*dt;}return null;};
  return {Vpp:amp,Vmax:mx,Vmin:mn,Vavg:avg,Vrms:Math.sqrt(sq/n),Freq:per?1/per:null,Period:per,'Duty+':pw!=null&&per?pw/per*100:above/n*100,Rise:edge(rises,true),Fall:edge(falls,false),'+Width':pw,'-Width':nw};}
function fmtMeas(r,v){return v==null||!isFinite(v)?'—':r==='Duty+'?v.toFixed(1)+' %':si(v,MU[r]);}

/* ===== CURSORS =====
   Screen-anchored like a real scope: X1/X2 are fractions of the plot width, Y1/Y2 are divisions from centre.
   Modes: x (time) · y (voltage, needs a source) · xy · track (X cursors, Y follows the source trace). */
const CUR_MODES=[['off','关'],['x','X 时间'],['y','Y 电压'],['xy','X+Y'],['track','X+Y跟踪']];
let hoverCursor=null,legendRect=null,legendGrab=null;
function isXYMode(mode){return mode==='xy'||mode==='track';}

function curSource(){const C=st.cur;if(C.src==='math'){const o=mathTrace();return o?{name:'MATH',color:TH.math,vdiv:mathVdiv(o),off:st.math.off,data:o,unit:st.math.mode==='CH1×CH2'?'V2':'V',on:true}:null;}
  const c=st.ch[C.src];if(!c)return null;const i=frame?frame.names.indexOf(c.name):-1;return {name:c.name,color:c.color,vdiv:c.vdiv,off:c.off,data:i>=0?frame.data[i]:null,unit:'V',on:c.on};}
function frameChannel(k){const ui=st.ch[k],h=frame?.head.channels.find(c=>c.index===k+1);if(!h)return {...ui};
 const c={...ui,on:h.display,vdiv:h.vdiv,off:h.offset_div,probe:h.probe,coup:h.coupling,inv:h.inverse};
 const preview=!replayActive?offsetPreview(k):null;if(preview)c.off=preview.value;
 if(typeof traceDrag!=='undefined'&&traceDrag?.id===c.name&&traceDrag.moved)c.off=ui.off;
 return c;
}
function curSamples(){if(!frame)return [];const rows=[];
 frame.names.forEach((name,i)=>{const c=frameChannel(Number(name.slice(2))-1);if(c&&c.on)rows.push({name,color:c.color,data:frame.data[i],vdiv:c.vdiv,off:c.off,unit:'V',t0:frame.t0,dt:frame.dt,inv:false});});
 const m=mathTrace();if(m)rows.push({name:'MATH',color:TH.math,data:m,vdiv:mathVdiv(m),off:st.math.off,unit:st.math.mode==='CH1×CH2'?'V2':'V',t0:frame.t0,dt:frame.dt});
 st.refs.forEach(r=>{if(r.on)rows.push({name:r.name,color:refColor(r),data:r.volts,vdiv:r.vdiv,off:r.off,unit:'V',t0:r.t0,dt:r.dt});});return rows;
}
function cursorVoltage(row,time){const i=Math.round((time-row.t0)/row.dt);return i<0||i>=row.data.length?null:row.data[i];}
function curValues(){syncXYSnap();const C=st.cur;if(C.mode==='off'||!frame)return null;const span=frame.dt*Math.max(frame.N-1,0),rows=curSamples();
 const points=C.ids.map(id=>({id,x:C['x'+id],time:frame.t0+C['x'+id]*span}));
 const source=C.src==='math'?'MATH':typeof C.src==='string'?C.src:'CH'+(C.src+1),src=rows.find(r=>r.name===source);
 const a=points.find(p=>p.id===C.pair[0]),b=points.find(p=>p.id===C.pair[1]),delta=a&&b?b.time-a.time:null;
 return {points,rows,src,source,a,b,delta,frequency:delta?1/Math.abs(delta):null};
}
function cursorCenters(){const v=curValues();if(!v)return [];const G=geo();return v.points.map(p=>{const value=v.src?cursorVoltage(v.src,p.time):null;return {...p,x:PL+p.x*G.pw,y:value===null?G.cy:G.cy-(value/v.src.vdiv+v.src.off)*G.ph/YDIV,value,color:v.src?.color||TH.cursor};});}
function legendLines(v){const C=st.cur,lines=[{t:C.mode==='y'?'Y 电压 · '+v.source:'X 时间光标 · '+v.source+' · A/B: '+C.pair.map(i=>'X'+i).join(' / '),c:TH.muted}];
 if(C.mode!=='y'){
 for(const p of v.points)lines.push({t:'X'+p.id+'  '+si(p.time,'s'),c:TH.cursor});
 lines.push({t:'Δt '+si(v.delta,'s')+'   1/|Δt| '+si(v.frequency,'Hz'),c:TH.cursor});
 for(const r of v.rows){const a=v.a?cursorVoltage(r,v.a.time):null,b=v.b?cursorVoltage(r,v.b.time):null;lines.push({t:r.name+'  A '+si(a,r.unit)+'  B '+si(b,r.unit)+'  Δ '+si(a===null||b===null?null:b-a,r.unit),c:r.color});}}
 if((C.mode==='y'||isXYMode(C.mode))&&v.src){lines.push({t:C.yids.map(id=>'Y'+id+' '+si(cursorYValue(id,v.src),v.src.unit)).join(' · '),c:v.src.color});lines.push({t:'ΔY '+C.ypair.map(id=>'Y'+id).join(' → ')+' '+si(cursorYDelta(C.ypair,v.src),v.src.unit),c:v.src.color});}

 return lines;
}
function drawCursors(L,Tp,pw,ph,dy,cy){legendRect=null;const C=st.cur,v=curValues();if(!v)return;
 const tag=(x,y,text,color)=>{g.fillStyle=color;g.fillRect(x-16,y-9,32,18);g.fillStyle=inkFor(color);g.font='bold 11px Segoe UI';g.textAlign='center';drawText(g,text,x,y+4);g.textAlign='left';};
 if(C.mode!=='y')for(const p of cursorCenters()){
  const hot=hoverCursor==='x'+p.id||drag==='x'+p.id||(isXYMode(C.mode)&&(hoverCursor==='y'+p.id||drag==='y'+p.id));
  g.save();g.beginPath();g.rect(L,Tp,pw,ph);g.clip();g.setLineDash([]);g.strokeStyle=p.color;g.lineWidth=hot?2.2:1;
  g.beginPath();g.moveTo(p.x,Tp);g.lineTo(p.x,Tp+ph);g.stroke();g.restore();
  tag(Math.max(L+17,Math.min(L+pw-17,p.x)),Tp+11,'X'+p.id,p.color);
 }
 if((C.mode==='y'||isXYMode(C.mode))&&v.src)for(const n of C.yids.map(id=>'y'+id)){if(C.mode==='track'&&!xySnapValues.has(Number(n.slice(1))))continue;const y=cy-C[n]*dy;g.strokeStyle=v.src.color;g.lineWidth=(hoverCursor===n||drag===n||(isXYMode(C.mode)&&(hoverCursor==='x'+n.slice(1)||drag==='x'+n.slice(1))))?2.2:1;g.setLineDash([]);g.beginPath();g.moveTo(L,y);g.lineTo(L+pw,y);g.stroke();tag(L+pw-18,y,n.toUpperCase(),v.src.color);}
 if(isXYMode(C.mode)){g.save();g.beginPath();g.rect(L,Tp,pw,ph);g.clip();for(const p of xyPairPoints()){const hot=hoverCursor?.slice(1)===String(p.id)||drag?.slice(1)===String(p.id);g.strokeStyle=v.src?.color||TH.cursor;g.lineWidth=hot?2.5:1.5;g.strokeRect(p.x-5,p.y-5,10,10);g.fillStyle=g.strokeStyle;g.font='bold 11px Segoe UI';drawText(g,'XY'+p.id,p.x+9,p.y-9);}g.restore();}
 if(C.legend!=='off'){const lines=legendLines(v);g.font='12px Cascadia Mono,Consolas,monospace';const w=Math.min(pw-12,Math.max(...lines.map(l=>g.measureText(l.t).width))+22),h=14+lines.length*18,pos=C.legendPos;
 const x0=pos?L+pos.x*Math.max(0,pw-w):C.legend==='tl'?L+6:L+pw-w-6,y0=pos?Tp+pos.y*Math.max(0,ph-h):Tp+28;legendRect={x:x0,y:y0,w,h};
 g.save();g.beginPath();g.rect(x0,y0,w,h);g.clip();g.fillStyle=TH.boxBg;g.fillRect(x0,y0,w,h);g.strokeStyle=TH.boxLine;g.strokeRect(x0+.5,y0+.5,w,h);lines.forEach((l,i)=>{g.fillStyle=l.c;drawText(g,l.t,x0+11,y0+20+i*18);});g.restore();}
}
function cursorHit(x,y){const C=st.cur;if(C.mode==='off')return null;const G=geo(),hits=[];
 if(isXYMode(C.mode)){const pairs=xyPairPoints().map(p=>({...p,d:Math.hypot(x-p.x,y-p.y)})).sort((a,b)=>a.d-b.d);if(pairs[0]?.d<12)return 'x'+pairs[0].id;}
 if(C.mode!=='y'&&y>=PT&&y<=PT+G.ph)for(const p of cursorCenters()){
  const tagX=Math.max(PL+17,Math.min(PL+G.pw-17,p.x)),d=Math.abs(x-p.x);
  if(d<8||(Math.abs(x-tagX)<=17&&Math.abs(y-(PT+11))<=10))hits.push(['x'+p.id,d]);
 }
 if((C.mode==='y'||isXYMode(C.mode))&&x>=PL&&x<=PL+G.pw)for(const n of C.yids.map(id=>'y'+id)){if(C.mode==='track'&&!xySnapValues.has(Number(n.slice(1))))continue;const d=Math.abs(y-(G.cy-C[n]*G.ph/YDIV));if(d<8)hits.push([n,x>=PL+G.pw-36?d-20:d]);}
 hits.sort((a,b)=>a[1]-b[1]);return hits[0]?.[0]||null;
}
function updCurTable(){const el=$('curTable'),v=curValues();if(!el)return;if(!v){el.innerHTML='<tr><td>打开光标并等待数据</td></tr>';return;}const C=st.cur;
 let h='<tr><th>测量 / 源</th>'+[1,2,3,4].map(id=>'<th>'+id+'</th>').join('')+'<th>B − A</th></tr>';
 const row=(name,values,delta,color)=>`<tr style="color:${color||TH.text}"><th>${name}</th>${values.map(v=>'<td>'+v+'</td>').join('')}<td>${delta}</td></tr>`;
 if(C.mode!=='y'){
 h+=row('X · 时间',[1,2,3,4].map(id=>{const p=v.points.find(p=>p.id===id);return p?si(p.time,'s'):'—';}),si(v.delta,'s'));
 for(const c of v.rows){const a=v.a?cursorVoltage(c,v.a.time):null,b=v.b?cursorVoltage(c,v.b.time):null;h+=row(c.name,[1,2,3,4].map(id=>{const p=v.points.find(p=>p.id===id);return p?si(cursorVoltage(c,p.time),c.unit):'—';}),si(a===null||b===null?null:b-a,c.unit),c.color);}}
 if(C.mode==='y'||isXYMode(C.mode))h+=row('Y · '+v.source,[1,2,3,4].map(id=>C.yids.includes(id)&&v.src?si(cursorYValue(id,v.src),v.src.unit):'—'),v.src?si(cursorYDelta(C.ypair,v.src),v.src.unit):'—',v.src?.color);
 el.innerHTML=h;const summary=$('cursorSummary');if(summary)summary.textContent=C.mode==='y'?'Y: '+C.ypair.map(id=>'Y'+id).join(' → '):'X: '+C.pair.map(id=>'X'+id).join(' → ')+' · 1/|Δt| '+si(v.frequency,'Hz')+((isXYMode(C.mode))?' · Y: '+C.ypair.map(id=>'Y'+id).join(' → '):'');
}
// X+Y waveform snap uses the exact data and time mapping used by the plotted source.
const xySnapValues=new Map();
function xySnapContext(){if(!frame)return null;const C=st.cur,name=C.src==='math'?'MATH':typeof C.src==='string'?C.src:'CH'+(C.src+1);const row=curSamples().find(r=>r.name===name);if(!row)return null;return {row,view:{t0:frame.t0,span:frame.dt*Math.max(frame.N-1,0)}};}
function syncXYSnap(){const C=st.cur;xySnapValues.clear();if(C.mode!=='track')return;const context=xySnapContext();if(!context)return;
 for(const id of C.ids){if(!C.yids.includes(id))continue;const p=HDSCursorSnap.atX(context.row,context.view,C['x'+id]);if(p){C['x'+id]=p.x;C['y'+id]=p.y;xySnapValues.set(id,p);}}
}
function cursorYValue(id,source){if(st.cur.mode==='track')return xySnapValues.get(id)?.value??null;return (st.cur['y'+id]-source.off)*source.vdiv;}
function cursorYDelta(pair,source){const a=cursorYValue(pair[0],source),b=cursorYValue(pair[1],source);return a===null||b===null?null:b-a;}
function moveSnapTo(id,target,linked,initial=null){const C=st.cur,c=xySnapContext();if(!c||!target)return;
 const items=initial||C.ids.map(i=>({id:i,x:C['x'+i]})),active=items.find(p=>p.id===id);if(!active)return;
 if(!linked){C['x'+id]=target.x;syncXYSnap();return;}
 const bounds=HDSCursorSnap.bounds(c.row,c.view);if(!bounds)return;
 // Shift in integer source-sample increments so linked cursors retain sample spacing.
 const indices=items.map(p=>({id:p.id,index:HDSCursorSnap.atX(c.row,c.view,p.x)?.index})).filter(p=>p.index!==undefined);
 const anchor=indices.find(p=>p.id===id);if(!anchor)return;
 let step=target.index-anchor.index;
 step=Math.max(bounds.lo-Math.min(...indices.map(p=>p.index)),Math.min(bounds.hi-Math.max(...indices.map(p=>p.index)),step));
 for(const p of indices)C['x'+p.id]=HDSCursorSnap.sample(c.row,c.view,p.index+step).x;
 syncXYSnap();
}
function moveSnappedXY(x,y,all){const C=st.cur,c=xySnapContext();if(!c||!xyGrab)return;const initial=xyGrab.positions.find(p=>p.id===xyGrab.id);if(!initial)return;
 const target=xyGrab.axis==='y'?HDSCursorSnap.atY(c.row,c.view,initial.y-(y-xyGrab.y)/xyGrab.dy,C['x'+xyGrab.id]):HDSCursorSnap.atX(c.row,c.view,initial.x+(x-xyGrab.x)/xyGrab.pw);
 moveSnapTo(xyGrab.id,target,all,xyGrab.positions);
}
function nudgeSnappedXY(key,d,all){syncXYSnap();const c=xySnapContext(),id=Number(key.slice(1)),current=xySnapValues.get(id);if(!c||!current)return;
 const b=HDSCursorSnap.bounds(c.row,c.view);
 const target=key[0]==='y'?HDSCursorSnap.atY(c.row,c.view,current.y+d*.04,current.x):HDSCursorSnap.sample(c.row,c.view,Math.max(b.lo,Math.min(b.hi,current.index+d)));
 moveSnapTo(id,target,all);
}
// In X+Y, matching numbers form free 2D pairs, not waveform-snapped tracking cursors.
let xyGrab=null;
function ensureXYPairs(){const C=st.cur;if(!isXYMode(C.mode))return;const ids=[...new Set([...C.ids,...C.yids])].sort();C.ids=[...ids];C.yids=[...ids];}
function xyPairPoints(){if(!isXYMode(st.cur.mode))return [];syncXYSnap();const G=geo();return st.cur.ids.filter(id=>st.cur.yids.includes(id)&&(st.cur.mode!=='track'||xySnapValues.has(id))).map(id=>({id,x:PL+st.cur['x'+id]*G.pw,y:G.cy-st.cur['y'+id]*G.ph/YDIV}));}
function beginXYGrab(hit,x,y){ensureXYPairs();syncXYSnap();const C=st.cur,id=Number(hit.slice(1)),G=geo();xyGrab={id,axis:hit[0],x,y,pw:G.pw,dy:G.ph/YDIV,positions:C.ids.map(i=>({id:i,x:C['x'+i],y:C['y'+i]}))};}
function moveXYGrab(x,y,all){if(!xyGrab)return;if(st.cur.mode==='track'){moveSnappedXY(x,y,all);return;}const C=st.cur,items=all?xyGrab.positions:xyGrab.positions.filter(p=>p.id===xyGrab.id);let dx=(x-xyGrab.x)/xyGrab.pw,dy=-(y-xyGrab.y)/xyGrab.dy;
 dx=Math.max(-Math.min(...items.map(p=>p.x)),Math.min(1-Math.max(...items.map(p=>p.x)),dx));
 dy=Math.max(-4-Math.min(...items.map(p=>p.y)),Math.min(4-Math.max(...items.map(p=>p.y)),dy));
 for(const p of items){C['x'+p.id]=p.x+dx;C['y'+p.id]=p.y+dy;}}
function moveYCursor(key,value,linked){const C=st.cur,keys=linked?C.yids.map(i=>'y'+i):[key];let d=value-C[key];d=Math.max(-4-Math.min(...keys.map(k=>C[k])),Math.min(4-Math.max(...keys.map(k=>C[k])),d));keys.forEach(k=>C[k]+=d);}
function moveXCursor(key,value,linked){const C=st.cur;let d=value-C[key];const keys=linked?C.ids.map(i=>'x'+i):[key];d=Math.max(-Math.min(...keys.map(k=>C[k])),Math.min(1-Math.max(...keys.map(k=>C[k])),d));keys.forEach(k=>C[k]+=d);}

/* ===== MATH / REF ===== */
function mathTrace(){if(st.math.mode==='off'||!frame)return null;const i1=frame.names.indexOf('CH1'),i2=frame.names.indexOf('CH2');if(i1<0||i2<0)return null;const a=frame.data[i1],b=frame.data[i2],n=Math.min(a.length,b.length),o=new Float32Array(n);
  for(let i=0;i<n;i++)o[i]=st.math.mode==='CH1+CH2'?a[i]+b[i]:st.math.mode==='CH1-CH2'?a[i]-b[i]:a[i]*b[i];return o;}
function mathVdiv(o){if(st.math.vdiv)return st.math.vdiv;let m=0;for(const v of o)m=Math.max(m,Math.abs(v));return NICE.find(x=>x*3>=m)||NICE[NICE.length-1];}
const REF_COLORS={dark:['#a78bfa','#4ade80','#fb923c','#f472b6'],light:['#6d28d9','#15803d','#c2410c','#be185d']};
function refColor(r){return REF_COLORS[document.documentElement.dataset.theme==='light'?'light':'dark'][Number(r.name.slice(1))-1];}
function refsChanged(){if(/^R/.test(st.activeTrace)&&!st.refs.some(r=>r.name===st.activeTrace))st.activeTrace='CH'+(st.sel+1);refPane();buildMeas();updMeas();refBar();markDirty(true);}
function freezeRef(chName){
 if(!frame)return;const i=frame.names.indexOf(chName),k=parseInt(chName.slice(2))-1,c=frameChannel(k);
 if(i<0||!c||!c.on||frame.data[i].length<2)return;
 if(st.refs.length>=4){$('refNotice').textContent='R1–R4 已满,请先删除一条;不会自动覆盖参考。';return;}
 const slot=[1,2,3,4].find(n=>!st.refs.some(r=>r.name==='R'+n));
 const volts=Float32Array.from(frame.data[i]);
 st.refs.push({name:'R'+slot,src:chName,volts,vdiv:c.vdiv,off:c.off,dt:frame.dt,t0:frame.t0,on:true,time:new Date().toLocaleTimeString(),metrics:measure(volts,frame.dt)});
 refsChanged();
}
function refBar(){let bar=$('refBar');if(!bar){bar=document.createElement('div');bar.id='refBar';$('dtabs').after(bar);}
 bar.hidden=!st.refs.length;
 bar.innerHTML=st.refs.map((r,i)=>`<span class="ref-chip" style="color:${refColor(r)}"><button class="btn sm" onclick="selectTrace('${r.name}')" title="选中后拖动曲线或滚轮调整刻度">${st.activeTrace===r.name?'▶ ':''}${r.name}</button><button class="btn sm" onclick="A.refToggle(${i})" title="显示/隐藏">${r.on?'●':'○'}</button><button class="btn sm" onclick="document.querySelector('[data-d=ref]').click()" title="独立刻度与偏移">${si(r.vdiv,'V')}/div</button><button class="btn sm" data-delete-ref="${r.name}" onclick="A.refDel(${i})" aria-label="删除 ${r.name}">×</button></span>`).join('')+'<button class="btn sm" id="clearRefs" onclick="A.refClear()">清除全部参考</button><span id="refNotice" role="status"></span>';
}
/* ===== theme + canvas ===== */
const _inkCache=new Map();function inkFor(color){if(_inkCache.has(color))return _inkCache.get(color);const c=document.createElement('canvas');c.width=c.height=1;const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,1,1);const [r,gg,b]=x.getImageData(0,0,1,1).data;const lum=(0.2126*r+0.7152*gg+0.0722*b)/255;const ink=lum>0.5?'#000':'#fff';_inkCache.set(color,ink);return ink;}
const TH={};function loadTheme(){_inkCache.clear();const s=getComputedStyle(document.documentElement),v=n=>s.getPropertyValue(n).trim();Object.assign(TH,{plot:v('--plot-bg'),grid:v('--grid'),gridMinor:v('--grid-minor'),axis:v('--axis'),cursor:v('--cursor'),boxBg:v('--box-bg'),boxLine:v('--box-line'),muted:v('--muted'),dmm:v('--dmm-line'),math:v('--math'),trig:v('--trig'),text:v('--text')});st.ch[0].color=v('--ch1');st.ch[1].color=v('--ch2');}
const cv=$('plot'),g=cv.getContext('2d');
function fit(c){const r=c.getBoundingClientRect(),d=devicePixelRatio||1,w=Math.round(r.width*d),h=Math.round(r.height*d);if(c.width!==w||c.height!==h){c.width=w;c.height=h;}return [r.width,r.height,d];}
function geo(){const r=cv.getBoundingClientRect();return {W:r.width,H:r.height,pw:r.width-PL-PR,ph:r.height-PT-PB,cx:PL+(r.width-PL-PR)/2,cy:PT+(r.height-PT-PB)/2};}
// Pick the same segments we draw, in canvas visual CSS pixels (also correct under app scaling).
let traceDrag=null,traceHover=null;
function triggerMarker(){
 const G=geo(),it=frame?.head.trig?.items||{},k=triggerGrab?triggerGrab.k:(/2/.test(it.channel||('CH'+(st.trig.src+1)))?1:0),c=frameChannel(k);
 const read=typeof it.level==='number'?it.level:parseNum(it.level);
 const level=triggerGrab||triggerLevelPending?st.trig.level:(Number.isFinite(read)?read:st.trig.level);
 const dispInv=Boolean(c.inv)!==Boolean(pcInverted[k]);
 const shownLevel=dispInv?-level:level;
 const y=Math.max(PT,Math.min(PT+G.ph,G.cy-(shownLevel/c.vdiv+c.off)*G.ph/YDIV));
 return {k,c,level,y,x:PL+G.pw+11};
}
function triggerHit(x,y){if(!frame)return false;const p=triggerMarker();return Math.abs(x-p.x)<=14&&Math.abs(y-p.y)<=14;}

function plotTraces(){if(!frame)return [];const out=[];
 frame.names.forEach((name,i)=>{const k=Number(name.slice(2))-1,c=frameChannel(k);if(c&&c.on)out.push({id:name,kind:'live',obj:st.ch[k],data:frame.data[i],vdiv:c.vdiv,off:c.off,inv:false,k,color:c.color});});
 st.refs.forEach(r=>{if(r.on)out.push({id:r.name,kind:'ref',obj:r,data:r.volts,vdiv:r.vdiv,off:r.off,inv:false,color:refColor(r)});});
 const m=mathTrace();if(m)out.push({id:'MATH',kind:'math',obj:st.math,data:m,vdiv:mathVdiv(m),off:st.math.off,inv:false,color:TH.math});
 return out;
}
function tracePoint(t,i,G){const f=t.kind==='ref'?(t.obj.t0+i*t.obj.dt-frame.t0)/(frame.dt*Math.max(frame.N-1,1)):i/Math.max(t.data.length-1,1);
 return {x:PL+f*G.pw,y:G.cy-(t.data[i]/t.vdiv+t.off)*G.ph/YDIV};}
function traceMarkers(){const G=geo();return plotTraces().map(t=>({...t,x:PL-2,y:Math.min(PT+G.ph-10,Math.max(PT+10,G.cy-t.off*G.ph/YDIV))}));}
function pickTrace(x,y){const G=geo(),hits=[];
 if(x<PL){for(const t of traceMarkers()){const d=Math.abs(y-t.y);if(x>=PL-34&&d<12)hits.push({t,d});}}
 else if(x<=PL+G.pw&&y>=PT&&y<=PT+G.ph){
  for(const t of plotTraces()){let best=Infinity;
   for(let i=1;i<t.data.length;i++){const a=tracePoint(t,i-1,G),b=tracePoint(t,i,G);if(Math.max(a.x,b.x)<x-9||Math.min(a.x,b.x)>x+9)continue;
    const dx=b.x-a.x,dy=b.y-a.y,q=Math.max(0,Math.min(1,((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy||1)));
    best=Math.min(best,Math.hypot(x-a.x-q*dx,y-a.y-q*dy));}
   if(best<=9)hits.push({t,d:best});}
 }
 return hits.sort((a,b)=>Math.abs(a.d-b.d)<1?(a.t.id===st.activeTrace?-1:b.t.id===st.activeTrace?1:0):a.d-b.d).map(h=>h.t);
}
function selectTrace(id){st.activeTrace=id;if(/^CH[12]$/.test(id))st.sel=Number(id.slice(2))-1;rail();refBar();markDirty(true);}
function scaleSelected(d){const t=plotTraces().find(t=>t.id===st.activeTrace);if(!t)return;
 if(t.kind==='live')A.scale(t.k,d);else if(t.kind==='ref')A.refScale(st.refs.indexOf(t.obj),d);else A.mathVd(d);}
function paintTraceMarkers(){g.save();g.font='bold 10px Segoe UI';
 for(const t of traceMarkers()){const right=PL-2,left=PL-34,y=t.y;g.fillStyle=t.color;g.beginPath();g.moveTo(left,y-9);g.lineTo(right-7,y-9);g.lineTo(right,y);g.lineTo(right-7,y+9);g.lineTo(left,y+9);g.closePath();g.fill();
 if(st.activeTrace===t.id){g.strokeStyle=TH.text;g.lineWidth=1.5;g.stroke();}
 g.fillStyle=inkFor(t.color);g.textAlign='right';g.textBaseline='middle';drawText(g,t.id==='MATH'?'M':t.id,right-9,y);}
 g.restore();}
function trace(a,L,pw,yOf,c){g.beginPath();const n=a.length;for(let k=0;k<n;k++){const x=L+k/(n-1)*pw,y=yOf(c,a[k]);k?g.lineTo(x,y):g.moveTo(x,y);}g.stroke();}
function draw(){const [W,H,d]=fit(cv);g.setTransform(d,0,0,d,0,0);const L=PL,Tp=PT,pw=W-PL-PR,ph=H-Tp-PB,dx=pw/XDIV,dy=ph/YDIV,cx=L+pw/2,cy=Tp+ph/2;
  g.fillStyle=TH.plot;g.fillRect(0,0,W,H);
  g.strokeStyle=TH.grid;g.lineWidth=1;g.beginPath();for(let i=0;i<=XDIV;i++){const x=Math.round(L+i*dx)+.5;g.moveTo(x,Tp);g.lineTo(x,Tp+ph);}for(let j=0;j<=YDIV;j++){const y=Math.round(Tp+j*dy)+.5;g.moveTo(L,y);g.lineTo(L+pw,y);}g.stroke();
  g.fillStyle=TH.gridMinor;for(let i=0;i<XDIV;i++)for(let k=1;k<5;k++)g.fillRect(L+i*dx+k*dx/5-.5,cy-2,1,4);for(let j=0;j<YDIV;j++)for(let k=1;k<5;k++)g.fillRect(cx-2,Tp+j*dy+k*dy/5-.5,4,1);
  g.strokeStyle=TH.axis;g.beginPath();g.moveTo(cx+.5,Tp);g.lineTo(cx+.5,Tp+ph);g.moveTo(L,cy+.5);g.lineTo(L+pw,cy+.5);g.stroke();
  if(!frame){g.fillStyle=TH.muted;g.font='15px Segoe UI';g.textAlign='center';drawText(g,st.conn==='open'?(st.alive?'等待第一帧...':'采集已停止'):'未连接后端',cx,cy-8);g.textAlign='left';return;}
  const {data,names}=frame;const chOf=i=>frameChannel(parseInt(names[i].replace(/\D/g,''))-1);const yOf=(c,v)=>cy-(v/c.vdiv+c.off)*dy;
  // Explicit guard outside the calibrated 8-div grid. No sample, gain or offset changes.
  const guard=Math.min(PT-4,PB-4,dy*.12);
  g.save();g.beginPath();g.rect(L,Tp-guard,pw,ph+2*guard);g.clip();
  if(st.disp.persist){const now=performance.now();if(st.disp.persist!==99)persistBuf=persistBuf.filter(entry=>now-entry.at<=st.disp.persist*1000);
    persistBuf.forEach((entry,fi)=>{g.globalAlpha=.08+.25*(fi+1)/persistBuf.length;g.lineWidth=1;entry.data.forEach((a,i)=>{const k=Number(entry.names[i].slice(2))-1,c=frameChannel(k);if(c.on){g.strokeStyle=c.color;trace(a,L,pw,yOf,c);}});});g.globalAlpha=1;}else persistBuf=[];
  st.refs.forEach(r=>{if(!r.on)return;g.setLineDash([6,4]);g.strokeStyle=refColor(r);g.lineWidth=st.activeTrace===r.name?2.5:1.6;g.beginPath();
    // Preserve the captured time axis. Never stretch a reference to match a new live record.
    for(let i=0;i<r.volts.length;i++){const x=L+(r.t0+i*r.dt-frame.t0)/(frame.dt*Math.max(frame.N-1,1))*pw,y=yOf(r,r.volts[i]);i?g.lineTo(x,y):g.moveTo(x,y);}g.stroke();g.setLineDash([]);});
  const mo=mathTrace();let mvd=null;if(mo){mvd=mathVdiv(mo);const mc={vdiv:mvd,off:st.math.off,inv:false};g.strokeStyle=TH.math;g.lineWidth=st.activeTrace==='MATH'?2.5:1.5;g.shadowColor=TH.math;g.shadowBlur=4;trace(mo,L,pw,yOf,mc);g.shadowBlur=0;}
  data.forEach((a,i)=>{const c=chOf(i);if(!c.on)return;g.strokeStyle=c.color;g.fillStyle=c.color;g.lineWidth=c.name===st.activeTrace?2.5:1.6;g.shadowColor=c.color;g.shadowBlur=6;
    if(st.disp.dots){for(let k=0;k<a.length;k++)g.fillRect(L+k/(a.length-1)*pw-1,yOf(c,a[k])-1,2,2);}else trace(a,L,pw,yOf,c);g.shadowBlur=0;});
  g.restore();
  const beyondGrid=data.some((a,i)=>{const c=chOf(i);return c.on&&a.some(v=>Math.abs(v/c.vdiv+c.off)>YDIV/2+1e-5);});
  if(beyondGrid){g.save();g.fillStyle=TH.muted;g.font='10px Segoe UI';g.textAlign='right';g.fillText(HDSI18n.language==='en'?'Outside grid: display margin only':'\u7f51\u683c\u5916\u4e3a\u663e\u793a\u4f59\u91cf',L+pw,Tp-10);g.restore();}
  paintTraceMarkers();g.font='bold 13px Segoe UI';
  const ty=triggerMarker().y;g.fillStyle=TH.trig;g.beginPath();g.moveTo(L+pw+20,ty-9);g.lineTo(L+pw+2,ty);g.lineTo(L+pw+20,ty+9);g.closePath();g.fill();g.fillStyle=inkFor(TH.trig);drawText(g,'T',L+pw+8,ty+5);
  const tx=Math.max(L+7,Math.min(L+pw-7,cx+st.hpos*dx));g.fillStyle=TH.trig;g.beginPath();g.moveTo(tx-7,Tp-16);g.lineTo(tx+7,Tp-16);g.lineTo(tx,Tp-3);g.closePath();g.fill();
  if(frame.clip.some(c=>c[0]+c[1]>0)){g.fillStyle='#ff5c5c';g.font='bold 12px Segoe UI';drawText(g,'CLIP',L+pw-40,Tp+16);}
  drawCursors(L,Tp,pw,ph,dy,cy);
  if(st.hover&&!drag){const hx=L+st.hover*pw;g.strokeStyle=TH.axis;g.setLineDash([2,4]);g.beginPath();g.moveTo(hx,Tp);g.lineTo(hx,Tp+ph);g.stroke();g.setLineDash([]);}
}
const fcv=$('fft'),fg=fcv.getContext('2d');
function drawFFT(){if(!frame||!$('ws-scope').classList.contains('active')||!$('d-fft').classList.contains('active'))return;const [W,H,d]=fit(fcv);fg.setTransform(d,0,0,d,0,0);fg.fillStyle=TH.plot;fg.fillRect(0,0,W,H);
  const c=frameChannel(st.sel),idx=frame.names.indexOf(c.name);if(idx<0||!c.on){fg.fillStyle=TH.muted;fg.font='13px Segoe UI';drawText(fg,c.name+' — no data',10,18);return;}const a=frame.data[idx];if(a.length<2)return;
  const M=Math.min(a.length,4096);let N=1;while(N<M&&N<4096)N*=2;const re=new Float64Array(N),im=new Float64Array(N);
  let mean=0;for(let i=0;i<M;i++)mean+=a[i];mean/=M;
  for(let i=0;i<M;i++)re[i]=(a[i]-mean)*(.5-.5*Math.cos(2*Math.PI*i/M));
  for(let i=1,j=0;i<N;i++){let bit=N>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;if(i<j){[re[i],re[j]]=[re[j],re[i]];}}
  for(let len=2;len<=N;len<<=1){const ang=-2*Math.PI/len,wr=Math.cos(ang),wi=Math.sin(ang);for(let i=0;i<N;i+=len){let cr=1,ci=0;for(let k=0;k<len/2;k++){const ur=re[i+k],ui=im[i+k],vr=re[i+k+len/2]*cr-im[i+k+len/2]*ci,vi=re[i+k+len/2]*ci+im[i+k+len/2]*cr;re[i+k]=ur+vr;im[i+k]=ui+vi;re[i+k+len/2]=ur-vr;im[i+k+len/2]=ui-vi;const t=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=t;}}}
  const mags=[];let pk=0,pkDb=-120,pkI=1;for(let k=1;k<N/2;k++){const vrms=(Math.hypot(re[k],im[k])*4/M)/Math.SQRT2,db=20*Math.log10(vrms+1e-9);mags.push(db);if(vrms>pk){pk=vrms;pkDb=db;pkI=k;}}
  let interpBin=pkI;const idx0=pkI-1;if(idx0>0&&idx0<mags.length-1){const alpha=mags[idx0-1],beta=mags[idx0],gamma=mags[idx0+1],denom=alpha-2*beta+gamma;if(denom<-1e-12){const delta=0.5*(alpha-gamma)/denom;if(Math.abs(delta)<=0.5)interpBin=pkI+delta;}}
  fg.strokeStyle=TH.grid;fg.beginPath();for(let i=0;i<=10;i++){const x=i*W/10;fg.moveTo(x,0);fg.lineTo(x,H);}for(let j=1;j<4;j++){fg.moveTo(0,j*H/4);fg.lineTo(W,j*H/4);}fg.stroke();
  fg.strokeStyle=c.color;fg.lineWidth=1.3;fg.beginPath();mags.forEach((m,i)=>{const x=i/mags.length*W,y=H-(m+80)/80*H;i?fg.lineTo(x,y):fg.moveTo(x,y);});fg.stroke();
  const fs=1/frame.dt,pkFreq=interpBin*fs/N;fg.fillStyle=TH.muted;fg.font='13px Cascadia Mono,Consolas,monospace';drawText(fg,`${c.name} FFT · Hann ${M}→${N} 点 · DC ${si(mean,'V')} · 0 ... ${si(fs/2,'Hz')} · 分辨率 ${si(fs/N,'Hz')} · 0 dBV (1 Vrms) / −80 dBV`,10,18);
  fg.fillStyle=c.color;drawText(fg,`峰值 ${si(pkFreq,'Hz')}  ${si(pk,'Vrms')} (${pkDb.toFixed(1)} dBV)`,10,36);}

/* ===== rail (controls) — every change goes to the device, HEAD sync confirms ===== */
function seg(opts,cur,stmt){return `<div class="seg">${opts.map(o=>`<button class="${o===cur?'on':''}" onclick="${stmt.replace('$v',`'${o}'`)}">${o}</button>`).join('')}</div>`;}
function sel(k){st.sel=k;st.activeTrace='CH'+(k+1);rail();refBar();markDirty(true);}
function err(e){termLine('err','! '+e.message);console.warn(e);if(frame&&!replayActive){holdSyncUntil=0;syncFromHead(frame.head);}let n=$('controlError');if(!n){n=document.createElement('div');n.id='controlError';n.setAttribute('role','alert');document.body.appendChild(n);}n.textContent=e.message;n.hidden=false;clearTimeout(n._timer);n._timer=setTimeout(()=>n.hidden=true,10000);}
const A={
  scale(k,d){if(probePending[k])return;const c=st.ch[k];const i=Math.min(VDIV_1X.length-1,Math.max(0,nearestIdx(VDIV_1X,c.vdiv/c.probe)+d));c.vdiv=VDIV_1X[i]*c.probe;rail();channelControls.put('scale:'+k,'set_scale',{ch:k+1,value:c.vdiv,probe:c.probe});},
  offset(k,delta){const c=st.ch[k];c.off=Math.round((c.off+delta)*2)/2;rail();A.offsetAbs(k);},
  offsetAbs(k){if(replayActive)return;const value=Math.round(st.ch[k].off*CODES_PER_DIV);offsetPreviews[k]={value:value/CODES_PER_DIV,deadline:performance.now()+23000};channelControls.put('offset:'+k,'set_offset',{ch:k+1,value});},
  on(k){st.ch[k].on=!st.ch[k].on;rail();channelControls.put('display:'+k,'set_display',{ch:k+1,value:st.ch[k].on});},
  coup(k,v){st.ch[k].coup=v;rail();channelControls.put('coupling:'+k,'set_coupling',{ch:k+1,value:v});},
  async probe(k,v){if(probePending[k]||replayActive)return;if(channelControls.has('scale:'+k)||channelControls.has('offset:'+k)){err(new Error(HDSI18n.language==='en'?'Wait for this channel adjustment before changing probe ratio':'\u8bf7\u7b49\u5f85\u5f53\u524d\u901a\u9053\u8c03\u6574\u5b8c\u6210\u540e\u518d\u5207\u6362\u63a2\u5934\u500d\u7387'));return;}probePending[k]=true;rail();
   try{await send('set_probe',{ch:k+1,value:v});holdSyncUntil=0;if(frame)syncFromHead(frame.head);}
   catch(e){err(e);}finally{probePending[k]=false;rail();}
  },
  inv(k){if(![0,1].includes(k))return;pcInverted[k]=!pcInverted[k];st.ch[k].inv=pcInverted[k];applyPCInversion();persistBuf=[];lastStatsFrameKey=null;st.meas.hist=[{},{}];rail();updMeas();updCurTable();},
  tdiv(d){st.tdiv=Math.min(TDIV.length-1,Math.max(0,st.tdiv+d));rail();queueTimebase(TDIV[st.tdiv]);},
  hpos(d){st.hpos=Math.round(d===0?0:st.hpos+d);rail();channelControls.put('horizontal','set_h_offset',{value:st.hpos});},
  depth(v){st.acq.depth=v;rail();channelControls.put('depth','set_mem_depth',{value:v});},
  tsrc(k){const m=st.trigMem[k];st.trig.src=k;st.trig.slope=m.slope;st.trig.level=m.level;rail();
    channelControls.put('trig:channel','set_trigger_channel',{ch:k+1,slope:m.slope==='rise'?'RISE':'FALL',level:m.level});},
  tslopeK(k,v){const sl=v.includes('rise')?'rise':'fall';st.trigMem[k].slope=sl;if(k===st.trig.src){st.trig.slope=sl;channelControls.put('trig:slope','set_trigger_slope',{value:sl==='rise'?'RISE':'FALL'});}rail();},
  tlevelK(k,dv){const m=st.trigMem[k];m.level=Math.round((m.level+dv)*1e4)/1e4;if(k===st.trig.src){st.trig.level=m.level;A.tlevelAbs();}rail();},
  tlevelAbs(){if(replayActive)return;const value=st.trig.level;if(!Number.isFinite(value))return;st.trigMem[st.trig.src].level=value;channelControls.put('trig:level','set_trigger_level',{value});},
  t50K(k){if(!frame)return;const i=frame.names.indexOf('CH'+(k+1));if(i<0)return;const a=(frame.rawData||frame.data)[i];let mx=-1e9,mn=1e9;for(const v of a){if(v>mx)mx=v;if(v<mn)mn=v;}st.trigMem[k].level=(mx+mn)/2;if(k===st.trig.src){st.trig.level=st.trigMem[k].level;A.tlevelAbs();}rail();},
  tcoup(v){st.trig.coup=v;rail();channelControls.put('trig:coup','set_trigger_coupling',{value:v});},
  cols(){const cur=localStorage.getItem('hds-cols')||'auto';localStorage.setItem('hds-cols',cur==='auto'?'one':cur==='one'?'two':'auto');localStorage.removeItem('hds-rail-width');fitLayout();dispatchEvent(new Event('hds-rail-reset'));rail();},
  async tmode(v){if(triggerModePending||replayActive||!['Auto','Normal','Single'].includes(v))return;
   const singleAllowed=st.capabilities?st.capabilities.single_rearm:st.transport==='sim';
   if(v==='Single'&&!singleAllowed){err(new Error(st.capabilities?.reasons?.single_rearm?.[HDSI18n.language==='en'?'en':'zh']||'Single re-arm is unverified; use the instrument key'));return;}
   triggerModePending=true;st.trig.mode=v;rail();
   try{await send('set_trigger_sweep',{value:v==='Auto'?'AUTO':v==='Normal'?'NORMal':'SINGle'});}catch(e){err(e);}finally{triggerModePending=false;holdSyncUntil=0;if(frame)syncFromHead(frame.head);rail();}
  },
  acq(v){st.acq.mode=v;rail();if(v==='Average')send('set_average',{value:st.acq.avg}).catch(err);else channelControls.put('acq','set_acquire_mode',{value:v==='Peak'?'PEAK':'SAMPle'});},
  avg(v){st.acq.avg=+v;rail();if(st.acq.mode==='Average')send('set_average',{value:st.acq.avg}).catch(err);},
  dots(v){st.disp.dots=v==='点';rail();markDirty(false);},persist(v){st.disp.persist=[0,1,2,5,99][['Off','1s','2s','5s','∞'].indexOf(v)];persistBuf=[];rail();markDirty(false);},
  cur(){A.curMode(st.cur.mode==='off'?(st.cur.last||'x'):'off');},
  curMode(v){if(!CUR_MODES.some(m=>m[0]===v))return;xyGrab=null;drag=null;const C=st.cur;if(v!=='off')C.last=v;C.mode=v;ensureXYPairs();rail();curPane();markDirty(true);},curSrc(v){st.cur.src=v==='MATH'?'math':/^R/.test(v)?v:v==='CH2'?1:0;curPane();markDirty(false);},

  curLink(){st.cur.link=!st.cur.link;curPane();markDirty(false);},curLegend(v){st.cur.legendPos=null;st.cur.legend=v==='左上'?'tl':v==='右上'?'tr':'off';localStorage.setItem('hds-cur-legend',st.cur.legend);curPane();markDirty(false);},
  curReset(){st.cur.ids.forEach((id,i)=>st.cur['x'+id]=(i+1)/(st.cur.ids.length+1));st.cur.yids.forEach((id,i)=>st.cur['y'+id]=4-8*(i+1)/(st.cur.yids.length+1));curPane();markDirty(false);},
  curYAdd(){if(isXYMode(st.cur.mode)){A.curAdd();return;}const C=st.cur,id=[1,2,3,4].find(i=>!C.yids.includes(i));if(!id)return;C.yids.push(id);C.yids.sort();C['y'+id]=4-8*id/5;if(C.yids.length===2)C.ypair=[...C.yids];curPane();markDirty(false);},
  curYDel(id){if(isXYMode(st.cur.mode)){A.curDel(id);return;}const C=st.cur;if(C.yids.length<=1)return;C.yids=C.yids.filter(i=>i!==id);C.ypair=C.ypair.map(i=>C.yids.includes(i)?i:C.yids[0]);if(C.ypair[0]===C.ypair[1]&&C.yids.length>1)C.ypair[1]=C.yids.find(i=>i!==C.ypair[0]);curPane();markDirty(false);},
  curYPair(k,v){st.cur.ypair[k]=Number(v);updCurTable();markDirty(false);},
  curAdd(){const C=st.cur,id=[1,2,3,4].find(i=>!C.ids.includes(i));if(!id)return;C.ids.push(id);C.ids.sort();C['x'+id]=id/5;if(C.ids.length===2)C.pair=[...C.ids];ensureXYPairs();curPane();markDirty(false);},
  curDel(id){const C=st.cur;if(C.ids.length<=1)return;C.ids=C.ids.filter(i=>i!==id);if(isXYMode(C.mode)){C.yids=[...C.ids];C.ypair=C.ypair.map(i=>C.ids.includes(i)?i:C.ids[0]);if(C.ypair[0]===C.ypair[1]&&C.ids.length>1)C.ypair[1]=C.ids.find(i=>i!==C.ypair[0]);}C.pair=C.pair.map(i=>C.ids.includes(i)?i:C.ids[0]);if(C.pair[0]===C.pair[1]&&C.ids.length>1)C.pair[1]=C.ids.find(i=>i!==C.pair[0]);curPane();markDirty(false);},
  curPair(k,v){st.cur.pair[k]=Number(v);updCurTable();markDirty(false);},
  curNudge(n,d){const C=st.cur;if(C.mode==='track'){nudgeSnappedXY(n,d,C.link);updCurTable();markDirty(false);return;}if(n[0]==='x')moveXCursor(n,C[n]+d/Math.max(1,frame?frame.N-1:300),C.link);else moveYCursor(n,C[n]+d*.04,C.link);updCurTable();markDirty(false);},
  /* math / ref / meas / logger */
  mathMode(v){st.math.mode=v;mathPane();markDirty(true);},mathVd(d){const cur=st.math.vdiv||mathVdiv(mathTrace()||new Float32Array([1]));st.math.vdiv=d===0?null:NICE[Math.min(NICE.length-1,Math.max(0,nearestIdx(NICE,cur)+d))];mathPane();markDirty(false);},
  mathOff(d){st.math.off=Math.round((st.math.off+d)*2)/2;mathPane();markDirty(false);},
  refToggle(i){st.refs[i].on=!st.refs[i].on;refsChanged();markDirty(true);},refDel(i){st.refs.splice(i,1);refsChanged();markDirty(true);},refClear(){st.refs=[];refsChanged();markDirty(true);},
  refScale(i,d){const r=st.refs[i];r.vdiv=NICE[Math.max(0,Math.min(NICE.length-1,nearestIdx(NICE,r.vdiv)+d))];refsChanged();markDirty(false);},
  refOffset(i,d){st.refs[i].off=d===null?0:st.refs[i].off+d;refsChanged();markDirty(false);},
  measToggle(r){const it=st.meas.items;const i=it.indexOf(r);if(i>=0)it.splice(i,1);else if(it.length<10)it.push(r);localStorage.setItem('hds-meas',JSON.stringify(it));buildMeas();markDirty(true);},
  measStats(){st.meas.stats=!st.meas.stats;st.meas.hist=[{},{}];buildMeas();markDirty(true);},measReset(){st.meas.hist=[{},{}];lastStatsFrameKey=null;markDirty(true);},
  logSrc(v){st.logger.src=v;logPane();notifyView();},logItem(v){st.logger.item=v;logPane();},logInt(v){st.logger.interval=parseNum(v)*1000;if(st.logger.on){A.logStart();A.logStart();}logPane();},
  logStart(){const L=st.logger;if(L.on){clearInterval(L.timer);L.on=false;}else{L.on=true;L.timer=setInterval(logTick,L.interval);}logPane();notifyView();},
  logClear(){st.logger.rows=[];logPane();},
  logSave(){const L=st.logger;if(!L.rows.length)return;download(`hds_log_${L.src}_${L.item}_${stamp()}.csv`,new Blob(['time_iso,unix_s,source,item,value\n'+L.rows.map(r=>r.join(',')).join('\n')],{type:'text/csv'}));}
};
function vertCard(c,k){const hd=frame&&frame.head.channels.find(x=>x.index===k+1);
  return `<div class="card ch${k+1} ${k===st.sel?'sel':''}"><h4 onclick="sel(${k})"><b>${c.name}</b> 垂直 · ${si(c.vdiv,'V')}/div ${k===st.sel?'<span class="tag">已选 · 滚轮</span>':''}<span class="sw ${c.on?'on':''}" onclick="event.stopPropagation();A.on(${k})" title="通道开/关"></span></h4>
 <div class="row"><label>V/div</label><div class="step channel-wheel" data-channel-wheel="scale" data-channel="${k}" title="滚轮向上:减小 V/div(放大波形);向下:增大 V/div"><button onclick="A.scale(${k},-1)">−</button><span class="val">${si(c.vdiv,'V')}</span><button onclick="A.scale(${k},1)">+</button></div></div>
 <div class="row"><label>偏移</label><div class="step channel-wheel" data-channel-wheel="offset" data-channel="${k}" title="滚轮上下移动波形:每次 0.20 div;Shift+滚轮微调 0.04 div"><button onclick="A.offset(${k},-.5)">▼</button><span class="val">${c.off.toFixed(2)} div</span><button onclick="A.offset(${k},.5)">▲</button></div><button class="btn sm" onclick="st.ch[${k}].off=0;rail();A.offsetAbs(${k})">0</button></div>
 <div class="row"><label>耦合</label>${seg(['DC','AC','GND'],c.coup,`A.coup(${k},$v)`)}</div>
 <div class="row"><label>探头</label><fieldset class="probe-setting" ${probePending[k]?'disabled':''}>${seg(['1X','10X','100X','1000X'],c.probe+'X',`A.probe(${k},$v)`)}</fieldset>${probePending[k]?'<span class="probe-wait">...</span>':''}</div>
 <div class="row"><label>反相</label><span class="sw ${pcInverted[k]?'on':''}" data-pc-invert="${k}" title="PC APP \u53cd\u76f8" role="button" tabindex="0" aria-pressed="${pcInverted[k]}" onclick="A.inv(${k})"></span><label style="width:auto;margin-left:12px;color:var(--muted)">${hd&&hd.frequency?'设备测频 '+si(hd.frequency,'Hz'):''}</label></div></div>`;}
function trigCard(c,k){const t=st.trig,m=st.trigMem[k],act=t.src===k,hd=frame&&frame.head,stat=hd&&hd.runstatus?hd.runstatus.toUpperCase():(st.running?'RUN':'STOP');
  return `<div class="card trg ${act?'':'inactive'}"><h4>${act?`<span class="ct">● 触发源 ${c.name}</span><span class="ct" style="margin-left:auto">${stat}</span>`:`<span>触发 ${c.name}</span><button class="btn sm" style="margin-left:auto" onclick="A.tsrc(${k})" title="把 ${c.name} 设为触发源,并下发此处记忆的斜率/电平">设为触发源</button>`}</h4>
 <div class="row"><label>斜率</label>${seg(['↗ rise','↘ fall'],m.slope==='rise'?'↗ rise':'↘ fall',`A.tslopeK(${k},$v)`)}<button class="btn sm" style="margin-left:auto" onclick="A.t50K(${k})" title="电平设到 ${c.name} 当前波形的中点">50%</button></div>
 <div class="row"><label>电平</label><div class="step"><button onclick="A.tlevelK(${k},${-c.vdiv/5})">−</button><span class="val">${si(m.level,'V')}</span><button onclick="A.tlevelK(${k},${c.vdiv/5})">+</button></div></div>
 ${act?`<div class="row"><label>模式</label>${seg(['Auto','Normal','Single'],t.mode,`A.tmode($v)`)}</div>
 <div class="row"><label>触发耦合</label>${seg(['DC','AC'],t.coup,`A.tcoup($v)`)}<span class="hint" style="margin-left:auto">边沿触发</span></div>`:`<p class="hint" style="margin:6px 0 0">非当前触发源。斜率/电平先记在 PC 端,点"设为触发源"时自动下发。</p>`}</div>`;}
function rail(){const h=[],one=$('ws-scope').classList.contains('one-col'),cp=localStorage.getItem('hds-cols')||'auto';
  h.push(`<div class="pane-row" style="margin:0 2px 2px"><span class="hint">${one?'每个通道:垂直 / 触发 上下排列':'每行一个通道:左 垂直 · 右 触发'}</span><button class="btn sm" style="margin-left:auto" onclick="A.cols()" title="右栏布局:自动 → 单列 → 两列">⇆ ${cp==='auto'?'自动('+(one?'单列':'两列')+')':cp==='one'?'单列':'两列'}</button></div>`);
  st.ch.forEach((c,k)=>h.push(`<div class="chrow">${vertCard(c,k)}${trigCard(c,k)}</div>`));
  h.push(`<div class="row2"><div class="card"><h4>HORIZONTAL</h4><div class="row"><label>Time/div</label><div class="step"><button onclick="A.tdiv(-1)">−</button><span class="val" id="timebaseValue" title="滚轮调整 Time/div;也可 Shift+滚轮在波形区调整">${si(TDIV[st.tdiv],'s')}</span><button onclick="A.tdiv(1)">+</button></div></div>
 <div class="row"><label>位置</label><div class="step"><button onclick="A.hpos(-1)">◀</button><span class="val" id="horizontalPosition" title="左右拖动或滚轮调水平位置;双击归零">${st.hpos} div</span><button onclick="A.hpos(1)">▶</button></div><button class="btn sm" onclick="A.hpos(0)">0</button></div>
 <div class="row"><label>存储深度</label>${seg(['4K','8K'],st.acq.depth,`A.depth($v)`)}</div></div>
 <div class="card"><h4>ACQUIRE</h4><div class="row"><label>模式</label>${seg(['Sample','Peak','Average'],st.acq.mode,`A.acq($v)`)}</div>
 <div class="row"><label>平均</label>${seg(['4','16','64','128'],String(st.acq.avg),`A.avg($v)`)}</div>
 <div class="row"><label>状态</label><span class="hint">${frame?frame.head.datalen+' 点 · '+(frame.head.samplerate?si(frame.head.samplerate,'S/s'):''):'—'}</span></div></div></div>`);
  h.push(`<div class="row2"><div class="card"><h4>DISPLAY</h4><div class="row"><label>线型</label>${seg(['矢量','点'],st.disp.dots?'点':'矢量',`A.dots($v)`)}</div>
 <div class="row"><label>余辉</label>${seg(['Off','1s','2s','5s','∞'],['Off','1s','2s','5s','∞'][[0,1,2,5,99].indexOf(st.disp.persist)],`A.persist($v)`)}</div>
 <div class="row"><label>光标</label><span class="sw ${st.cur.mode!=='off'?'on':''}" onclick="A.cur()"></span><label style="width:auto;margin-left:10px;color:var(--muted)">${st.cur.mode==='off'?'':CUR_MODES.find(m=>m[0]===st.cur.mode)[1]+' · 见 CURSORS 面板'}</label></div></div>
 <div class="card"><h4>快捷键</h4><p class="hint" style="margin:0"><span class="kbd">Space</span> Freeze / Live · <span class="kbd">A</span> Auto · <span class="kbd">1</span>/<span class="kbd">2</span> 选通道 · <span class="kbd">C</span> 光标 · <span class="kbd">←→</span> Time/div · <span class="kbd">↑↓</span> V/div · <span class="kbd">R</span> 冻结参考<br>波形区:滚轮=V/div,Shift+滚轮=Time/div,拖动=偏移,拖右缘 T=触发电平,悬停=读数;光标线可拖,Alt+拖动联动</p></div></div>`);
  $('rail').innerHTML=h.join('');status();curPane();}
function status(){const c=st.ch,t=st.trig,hd=frame&&frame.head;let hv='';
  if(frame&&st.hover!=null){const i=Math.round(st.hover*(frame.N-1));hv=`<span class="hv">t ${si(frame.t0+st.hover*frame.T,'s')} `+frame.names.map((n,j)=>{const k=parseInt(n.slice(2))-1;return st.ch[k]&&st.ch[k].on?`<b class="c${k+1}">${n} ${si(frame.data[j][i],'V')}</b>`:'';}).join(' ')+'</span>';}
  $('statusline').innerHTML=`<span class="trace-selection">选中 ${st.activeTrace}</span><span class="c1 ${st.sel===0?'sel':''}">CH1 ${c[0].on?si(c[0].vdiv,'V')+' '+c[0].coup+' '+c[0].probe+'X':'off'}</span><span class="c2 ${st.sel===1?'sel':''}">CH2 ${c[1].on?si(c[1].vdiv,'V')+' '+c[1].coup+' '+c[1].probe+'X':'off'}</span>${st.math.mode!=='off'?`<span class="cm">M ${st.math.mode} ${si(st.math.vdiv||(frame?mathVdiv(mathTrace()||new Float32Array([0])):1),'V')}/div</span>`:''}<span>M ${si(TDIV[st.tdiv],'s')}/div</span><span class="ct">T CH${t.src+1} ${t.slope==='rise'?'↗':'↘'} ${si(t.level,'V')} ${t.mode}</span><span class="mu">${hd?hd.datalen+' pt'+(hd.samplerate?' · '+si(hd.samplerate,'S/s'):'')+' · '+st.acq.depth:''}</span>${hv}<span class="${st.running?'ok':'mu'}">${st.running?'● RUN'+(hd&&hd.runstatus?' · '+hd.runstatus.toUpperCase():''):'■ STOP'}</span><span class="mu">${st.fps.toFixed(1)} fps${st.errors?' · '+st.errors+' err':''}</span>`;}
function setRunBtn(){const b=$('btnRun'),en=HDSI18n.language==='en';b.textContent=displayFrozen?(en?'Resume live':'\u6062\u590d\u5b9e\u65f6'):(en?'Freeze view':'\u51bb\u7ed3\u753b\u9762');b.className='btn '+(displayFrozen?'stop':'run');b.disabled=replayActive||(!displayFrozen&&!frame);b.title=en?'PC display only; instrument acquisition and backend recording continue':'\u4ec5\u51bb\u7ed3\u7535\u8111\u753b\u9762\uff0c\u4eea\u5668\u91c7\u96c6\u548c\u540e\u7aef\u5f55\u5236\u7ee7\u7eed';
 let note=$('freezeNotice');if(!note){note=document.createElement('div');note.id='freezeNotice';document.querySelector('.plotwrap').prepend(note);}note.hidden=!displayFrozen;note.textContent=en?'PC VIEW FROZEN · measurements/cursors use this frame; instrument and recording continue':'\u7535\u8111\u753b\u9762\u5df2\u51bb\u7ed3 \u00b7 \u5149\u6807\u548c\u6d4b\u91cf\u4f7f\u7528\u5f53\u524d\u5e27 \u00b7 \u4eea\u5668\u4e0e\u5f55\u5236\u7ee7\u7eed';}
function setDisplayFrozen(active){if(active&&(!frame||replayActive))return;displayFrozen=active;offsetPreviews.fill(null);channelControls.cancel();traceDrag=null;triggerGrab=null;horizontalDrag=null;drag=null;persistBuf=[];document.body.classList.toggle('view-frozen',active);
 holdSyncUntil=0;if(active)syncFromHead(frame.head);else if(latestLivePacket)onFrame(latestLivePacket,true);else{frame=null;lastMeasVals=[null,null];}
 $('btnAuto').disabled=active||replayActive||!st.pcAutoSafe;setRunBtn();status();markDirty(true);}


/* ===== MEASURE pane: selectable items, optional statistics over the last 100 frames ===== */
let cells=[];
function buildMeas(){const items=st.meas.items;const more=MEAS_ALL.filter(r=>!items.includes(r));
  $('d-meas').innerHTML=`<table class="meas"><colgroup><col style="width:64px">${items.map(()=>'<col>').join('')}</colgroup><tr><th></th>${items.map(r=>`<th class="sel" title="点击移除" onclick="A.measToggle('${r}')">${r}</th>`).join('')}</tr>${st.ch.map((c,k)=>`<tr><td style="color:${c.color};font-weight:700">${c.name}</td>${items.map(r=>`<td style="color:${c.color}" data-m="${k}|${r}">—</td>`).join('')}</tr>`).join('')}${st.refs.map(r=>`<tr class="ref-measure" data-ref="${r.name}" style="color:${refColor(r)}"><td title="冻结参考 ${r.src} ${r.time}">${r.name}<small>冻结${r.on?'':' · 隐藏'}</small></td>${items.map(key=>`<td>${fmtMeas(key,r.metrics[key])}</td>`).join('')}</tr>`).join('')}</table>
  <div class="pane-row"><label>添加:</label>${more.map(r=>`<button class="btn sm" onclick="A.measToggle('${r}')">+ ${r}</button>`).join('')}<span style="flex:1"></span><button class="btn sm ${st.meas.stats?'on':''}" onclick="A.measStats()">统计 min/max/avg</button><button class="btn sm" onclick="A.measReset()">清零</button></div>
  <p class="hint">PC 端对每帧原始采样计算(Rise/Fall = 10–90%,宽度取中点交越均值);最多 10 项,选择会记住。</p>`;cells=[...document.querySelectorAll('#d-meas td[data-m]')];}
function updMeas(){if(!frame){lastMeasVals=[null,null];cells.forEach(td=>td.textContent="—");return;}const m=st.ch.map((c,k)=>{const i=frame.names.indexOf(c.name);return c.on&&i>=0?measure(frame.data[i],frame.dt):null;});lastMeasVals=m;
  const statsKey=String(frame.t)+'|'+frame._scaleSig;const newStatsFrame=statsKey!==lastStatsFrameKey;lastStatsFrameKey=statsKey;
  if(st.meas.stats&&newStatsFrame&&!replayActive&&!displayFrozen&&st.running)m.forEach((r,k)=>{if(!r)return;for(const key in r){const v=r[key];if(v==null)continue;const h=st.meas.hist[k][key]||(st.meas.hist[k][key]=[]);h.push(v);if(h.length>100)h.shift();}});
  cells.forEach(td=>{const [k,r]=td.dataset.m.split('|'),v=m[k]&&m[k][r];let txt=m[k]?fmtMeas(r,v):'—';
    if(st.meas.stats&&m[k]){const h=st.meas.hist[k][r];if(h&&h.length){let mn=1e99,mx=-1e99,s=0;for(const x of h){if(x<mn)mn=x;if(x>mx)mx=x;s+=x;}td.innerHTML=`${txt}<small>${fmtMeas(r,mn)} ... ${fmtMeas(r,mx)}</small><small>avg ${fmtMeas(r,s/h.length)} (${h.length})</small>`;return;}}
    td.textContent=txt;});}
function curPane(){ensureXYPairs();const C=st.cur,srcName=C.src==='math'?'MATH':typeof C.src==='string'?C.src:'CH'+(C.src+1),sources=['CH1','CH2','MATH',...st.refs.map(r=>r.name)];
 const options=(items,value)=>items.map(([k,l])=>`<option value="${k}" ${k===value?'selected':''}>${l}</option>`).join('');
 const axis=(key,ids,pair)=>{const y=key==='Y';return `<section class="cursor-axis"><div class="axis-title"><b>${key} 轴</b><button id="${y?'addYCursor':'addCursor'}" ${ids.length===4?'disabled':''} onclick="A.${y?'curYAdd':'curAdd'}()">+</button></div><div class="axis-chips">${ids.map(id=>`<button title="删除 ${key}${id}" data-remove-${y?'y':'x'}="${id}" ${ids.length===1?'disabled':''} onclick="A.${y?'curYDel':'curDel'}(${id})">${key}${id} ×</button>`).join('')}</div><div class="axis-pair">${['A','B'].map((label,k)=>`<label>${label}<select aria-label="${key} 比较 ${label}" onchange="A.${y?'curYPair':'curPair'}(${k},this.value)">${options(ids.map(id=>[String(id),key+id]),String(pair[k]))}</select></label>`).join('')}</div></section>`;};
 $('d-cur').innerHTML=`<div class="cursor-toolbar"><label title="X+Y: free paired drag; X+Y Track: locked to actual waveform samples">模式<select aria-label="光标模式" onchange="A.curMode(this.value)">${options(CUR_MODES,C.mode)}</select></label><label>源<select aria-label="光标源" onchange="A.curSrc(this.value)">${options(sources.map(v=>[v,v]),srcName)}</select></label><label>读数框<select aria-label="读数框位置" onchange="A.curLegend(this.value)">${options([['左上','左上'],['右上','右上'],['隐藏','隐藏']],C.legend==='tl'?'左上':C.legend==='tr'?'右上':'隐藏')}</select></label><button class="${C.link?'on':''}" onclick="A.curLink()" title="X+Y:全部十字成组平移;其他模式:同轴联动。Alt+拖动同效">联动</button><button onclick="A.curReset()">均布</button><span id="cursorSummary"></span></div><div class="cursor-content"><aside>${axis('X',C.ids,C.pair)}${axis('Y',C.yids,C.ypair)}</aside><table id="curTable" class="cursor-readings"></table></div>`;updCurTable();}
function mathPane(){const m=st.math,o=mathTrace();$('d-math').innerHTML=`<div class="pane-row"><label>运算</label>${seg(['off','CH1+CH2','CH1-CH2','CH1×CH2'],m.mode,`A.mathMode($v)`)}
 <label style="margin-left:14px">V/div</label><div class="step" style="flex:none;width:170px"><button onclick="A.mathVd(-1)">−</button><span class="val">${si(m.vdiv||(o?mathVdiv(o):1),m.mode==='CH1×CH2'?'V2':'V')}${m.vdiv?'':' auto'}</span><button onclick="A.mathVd(1)">+</button></div><button class="btn sm" onclick="A.mathVd(0)">auto</button>
 <label style="margin-left:14px">偏移</label><div class="step" style="flex:none;width:150px"><button onclick="A.mathOff(-.5)">▼</button><span class="val">${m.off.toFixed(1)} div</span><button onclick="A.mathOff(.5)">▲</button></div></div>
 <p class="hint">数学通道在 PC 端对两路原始采样逐点计算,以 <span class="cm">品红</span> 显示,左缘 M 标为其零电平。CH1×CH2 的单位为 V2(功率需再除以负载电阻)。</p>`;}
function refPane(){
 $('d-ref').innerHTML=`<div class="pane-row"><button class="btn sm" onclick="freezeRef('CH1')">冻结 CH1</button><button class="btn sm" onclick="freezeRef('CH2')">冻结 CH2</button><span class="hint">R1–R4 为冻结的虚拟通道,不是额外硬件输入。刻度/偏移独立;MEASURE 使用捕获时的数据和采样间隔。刷新页面会清空。</span></div>
 ${st.refs.map((r,i)=>`<div class="pane-row ref-controls" data-ref-controls="${r.name}" style="border-left:3px solid ${refColor(r)};padding-left:8px"><strong style="color:${refColor(r)}">${r.name}</strong><span class="hint">← ${r.src} · ${r.time} · ${r.volts.length} 点 · Δt ${si(r.dt,'s')}</span><label>V/div</label><button class="btn sm" onclick="A.refScale(${i},-1)">−</button><span>${si(r.vdiv,'V')}</span><button class="btn sm" onclick="A.refScale(${i},1)">+</button><label>偏移</label><button class="btn sm" onclick="A.refOffset(${i},-.5)">▼</button><span>${r.off.toFixed(2)} div</span><button class="btn sm" onclick="A.refOffset(${i},.5)">▲</button><button class="btn sm" onclick="A.refOffset(${i},null)">归零</button><button class="btn sm" onclick="A.refDel(${i})">删除 ${r.name}</button></div>`).join('')||'<p class="hint">选 CH1/CH2 后按 R 冻结。上方常驻参考栏可直接删除。</p>'}`;
 refBar();
}
function logTick(){const L=st.logger;let v=null;if(L.src==='DMM')v=isFinite(lastDmm)?lastDmm:null;else{const k=L.src==='CH1'?0:1;v=lastMeasVals[k]?lastMeasVals[k][L.item]:null;}
  if(replayActive||(displayFrozen&&L.src!=='DMM')||st.conn!=='open'||(L.src==='DMM'?performance.now()-lastDmmAt>1500:!st.running||performance.now()-receivedFrameAt>1500))return;
  if(v==null||!isFinite(v))return;const now=new Date();L.rows.push([now.toISOString(),(now.getTime()/1000).toFixed(3),L.src,L.src==='DMM'?'DMM':L.item,v.toPrecision(7)]);if(L.rows.length>200000)L.rows.shift();logPane();}
function logPane(){const L=st.logger,last=L.rows[L.rows.length-1];$('d-log').innerHTML=`<div class="pane-row"><label>源</label>${seg(['CH1','CH2','DMM'],L.src,`A.logSrc($v)`)}${L.src!=='DMM'?`<label>项目</label>${seg(['Vpp','Vrms','Vavg','Vmax','Vmin','Freq'],L.item,`A.logItem($v)`)}`:''}<label>间隔</label>${seg(['0.5s','1s','5s','30s','60s'],L.interval>=1000?(L.interval/1000)+'s':'0.5s',`A.logInt($v)`)}
 <button class="btn sm ${L.on?'stop':'run'}" onclick="A.logStart()">${L.on?'■ 停止记录':'● 开始记录'}</button><button class="btn sm" onclick="A.logSave()">下载 CSV</button><button class="btn sm" onclick="A.logClear()">清除</button></div>
 <p class="hint">${L.rows.length} 条记录${last?` · 最近 ${last[0].slice(11,19)} → ${last[4]}`:''}${L.on?' · 记录中':''}。CSV 列:time_iso, unix_s, source, item, value。记录由前端定时器驱动,页面须保持打开(可最小化到后台,但浏览器会把定时器降到 ≥1 s)。</p>`;}

/* ===== CSV export of the current frame ===== */
function exportCsv(){if(!frame)return;const names=frame.names,mo=mathTrace(),hd=frame.head;const lines=[`# HDS Studio frame ${new Date().toISOString()}`,`# device ${(frame.recordingDevice||st.idn)?(frame.recordingDevice||st.idn).model+' SN '+(frame.recordingDevice||st.idn).serial:'?'} · timebase ${si(hd.timebase,'s')}/div · ${names.map(n=>{const ch=hd.channels.find(c=>c.name===n);return n+' '+si(ch?.vdiv,'V')+'/div '+(ch?ch.coupling+' '+ch.probe+'X':'');}).join(' · ')}`,
  '# PC APP inversion: '+names.map((n,i)=>n+'='+!!frame.pcInverted?.[i]).join(', '),
  't_s,'+names.map(n=>n+'_V').join(',')+(mo?',MATH_'+st.math.mode:'')+(frame.pcInverted?.some(Boolean)?','+names.map(n=>n+'_RAW_V').join(','):'')];
  for(let i=0;i<frame.N;i++)lines.push((frame.t0+i*frame.dt).toPrecision(9)+','+frame.data.map(a=>a[i]!=null?a[i].toPrecision(6):'').join(',')+(mo?','+mo[i].toPrecision(6):'')+(frame.pcInverted?.some(Boolean)?','+frame.rawData.map(a=>a[i]!=null?a[i].toPrecision(6):'').join(','):''));
  download(`hds_frame_${stamp()}.csv`,new Blob([lines.join('\n')],{type:'text/csv'}));}

/* ===== SCPI console ===== */
const CMDS={'系统':['*IDN?',':TRIGger:STATus?',':RUNning RUN',':RUNning STOP',':AUTO'],'水平/采集':[':HORIzontal:SCALe?',':HORIzontal:OFFSet?',':ACQuire:MODe?',':ACQuire:DEPMem?'],'通道':[':CH1:SCALe?',':CH1:OFFSet?',':CH1:COUPling?',':CH1:PROBe?',':CH1:DISPlay?'],'触发':[':TRIGger:SINGle:SOURce?',':TRIGger:SINGle:EDGe?',':TRIGger:SINGle:EDGe:LEVel?',':TRIGger:SINGle:SWEep?'],'测量':[':MEASurement:CH1:PKPK?',':MEASurement:CH1:FREQuency?',':MEASurement:CH1:PERiod?',':MEASurement:CH2:PKPK?'],'DMM':[':DMM:MEAS?',':DMM:CONFigure?',':DMM:AUTO ON',':DMM:REL ON']};
$('cmdlist').innerHTML=Object.entries(CMDS).map(([k,v])=>`<h4>${k}</h4>${v.map(c=>`<div onclick="$('scpiIn').value='${c}';$('scpiIn').focus()">${c}</div>`).join('')}`).join('');
function termLine(cls,txt){const t=$('term');const s=document.createElement('span');s.className=cls;s.textContent=txt+'\n';t.appendChild(s);while(t.childElementCount>500)t.removeChild(t.firstElementChild);t.scrollTop=t.scrollHeight;}
const hist=[];let hi=0;
async function scpiSend(){const inp=$('scpiIn'),c=inp.value.trim();if(!c)return;hist.push(c);hi=hist.length;inp.value='';termLine('tx','> '+c);try{const r=await send('scpi',{value:c});if(c.endsWith('?'))termLine('rx','< '+(r===''?'(空回复 / 超时)':r));}catch(e){termLine('err','! '+e.message);}}
$('scpiSend').onclick=scpiSend;$('scpiClear').onclick=()=>{$('term').innerHTML='';};
$('scpiIn').addEventListener('keydown',e=>{if(e.key==='Enter')scpiSend();else if(e.key==='ArrowUp'){hi=Math.max(0,hi-1);e.target.value=hist[hi]||'';e.preventDefault();}else if(e.key==='ArrowDown'){hi=Math.min(hist.length,hi+1);e.target.value=hist[hi]||'';}});

/* ===== DMM ===== */
const dmm={buf:[],mx:-1e9,mn:1e9,sum:0,n:0,busy:false,switching:false,epoch:0,mode:null,unit:null};
const DMM_MODES={VOLTAGE_DC:['VOLTage:DC','DC voltage','V'],VOLTAGE_AC:['VOLTage:AC','AC voltage','V'],CURRENT_DC:['CURRent:DC','DC current','A'],CURRENT_AC:['CURRent:AC','AC current','A'],RESISTANCE:['RESistance','Resistance','Ω'],DIODE:['DIODe','Diode','V'],CONTINUITY:['CONTinuity','Continuity','Ω'],CAPACITANCE:['CAPacitance','Capacitance','F']};
function meterMode(raw){const s=String(raw||'').trim().toUpperCase().replace(/["']/g,'').replace(/[: ,]+/g,'_');
 const aliases={DCV:'VOLTAGE_DC',ACV:'VOLTAGE_AC',DCA:'CURRENT_DC',ACA:'CURRENT_AC'};if(aliases[s])return aliases[s];
 if(/^(VOLT(AGE)?|CURR(ENT)?)_(AC|DC)$/.test(s))return (s.startsWith('VOLT')?'VOLTAGE_':'CURRENT_')+(s.endsWith('AC')?'AC':'DC');
 return ({R:'RESISTANCE',RS:'CONTINUITY',C:'CAPACITANCE',RES:'RESISTANCE',RESISTANCE:'RESISTANCE',DIOD:'DIODE',DIODE:'DIODE',CONT:'CONTINUITY',CONTINUITY:'CONTINUITY',CAP:'CAPACITANCE',CAPACITANCE:'CAPACITANCE'})[s]||null;}
function meterReading(raw){const s=String(raw||'').trim();const m=s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([pnuμμmkKM]?)\s*(V|A|F|OHM|Ω)$/i);
 if(!m)return null;const prefix=m[2],factor=({'':1,p:1e-12,n:1e-9,u:1e-6,'μ':1e-6,'μ':1e-6,m:1e-3,k:1e3,K:1e3,M:1e6})[prefix];
 const value=Number(m[1])*factor,unit=/^(OHM|Ω)$/i.test(m[3])?'Ω':m[3].toUpperCase();return Number.isFinite(value)?{value,unit}:null;}
function resetDmm(){Object.assign(dmm,{buf:[],mx:-1e9,mn:1e9,sum:0,n:0});lastDmm=NaN;$('dmmVal').textContent='—';$('dmmUnit').textContent='';$('dmmBar').style.width='0%';
 const rows=$('dmmTable').rows;for(let i=0;i<3;i++)rows[i].cells[1].textContent='—';rows[3].cells[1].textContent='0';drawTrend();}
function dmmStatusText(zh,en){$('dmmStat').textContent=HDSI18n.language==='en'?en:zh;}
let lastDmmRange=null;
function renderDmmRangeState(result=null){
 if(result)lastDmmRange=typeof result.range==='string'&&result.range.trim()?result.range:null;
 const en=HDSI18n.language==='en',auto=$('dmmAuto'),range=$('dmmRange'),cap=st.capabilities;
 auto.disabled=!cap?.dmm_range_control;auto.classList.remove('on','run');auto.removeAttribute('aria-pressed');
 auto.textContent=en?'AUTO range':'AUTO \u91cf\u7a0b';
 auto.title=cap?.reasons?.dmm_range_control?.[en?'en':'zh']||(st.idn?.model?.toUpperCase()==='HDS242'?(en?'Unavailable for HDS242 in this app':'HDS242\u65e0\u6cd5\u4f7f\u7528'):(en?'Current model not verified':'\u5f53\u524d\u578b\u53f7\u5f85\u9a8c\u8bc1'));
 range.disabled=!cap?.dmm_range_control;range.textContent=en?'Range switching':'\u91cf\u7a0b\u5207\u6362';range.title=cap?.reasons?.dmm_range_control?.[en?'en':'zh']||(en?'Remote range switching is not verified. Use the instrument key.':'\u8fdc\u7a0b\u5207\u6863\u5c1a\u672a\u9a8c\u8bc1\u6709\u6548\uff0c\u8bf7\u4f7f\u7528\u673a\u8eab\u6309\u952e');
 $('dmmRangeState').textContent=(en?'Range readback: ':'\u91cf\u7a0b\u56de\u8bfb: ')+(lastDmmRange||(en?'unavailable':'\u672a\u83b7\u53d6'))+(en?' | Auto/manual: unknown | Controls unavailable':' | \u81ea\u52a8/\u624b\u52a8: \u672a\u77e5 | \u91cf\u7a0b\u63a7\u5236\u6682\u4e0d\u53ef\u7528');
}
function applyDmmSnapshot(result,expected=null){renderDmmRangeState(result);const mode=meterMode(result?.configuration);
 if(!mode||expected&&mode!==expected){resetDmm();dmm.mode=null;document.querySelectorAll('#dmmModes button').forEach(b=>b.classList.remove('on'));const raw=String(result?.reading||'').trim();$('dmmVal').textContent=raw&&!/^err(or)?\b/i.test(raw)?raw:'—';$('dmmUnit').textContent='';$('dmmMode').textContent=HDSI18n.language==='en'?'Mode unconfirmed · raw reading':'模式未确认 · 原始读数';dmmStatusText('模式回读未确认;原始读数仅供查看,不计入统计','Mode readback unconfirmed; raw reading shown without statistics');return;}
 if(dmm.mode!==mode){resetDmm();dmm.mode=mode;}
 const spec=DMM_MODES[mode];document.querySelectorAll('#dmmModes button').forEach(b=>b.classList.toggle('on',b.dataset.f===spec[0]));
 $('dmmMode').textContent=HDSI18n.language==='en'?spec[1]:({VOLTAGE_DC:'直流电压',VOLTAGE_AC:'交流电压',CURRENT_DC:'直流电流',CURRENT_AC:'交流电流',RESISTANCE:'电阻',DIODE:'二极管',CONTINUITY:'通断',CAPACITANCE:'电容'})[mode];
 const rawReading=String(result.reading||'').trim();
 if(!rawReading){lastDmm=NaN;$('dmmVal').textContent='—';$('dmmUnit').textContent='';dmmStatusText('\u65e0 DMM \u8bfb\u6570\uff1a\u8bf7\u786e\u8ba4\u673a\u8eab\u5df2\u5207\u6362\u81f3 DMM \u6a21\u5f0f','No DMM reading: check that the instrument is in DMM mode');return;}
 if(/^OL$/i.test(rawReading)){lastDmm=NaN;$('dmmVal').textContent='OL';$('dmmUnit').textContent='';dmmStatusText('\u5f00\u8def\u6216\u8d85\u91cf\u7a0b\uff1b\u4e0d\u8ba1\u5165\u6570\u503c\u7edf\u8ba1','Open circuit or overrange; excluded from numeric statistics');return;}
 const parsed=meterReading(result.reading);
 if(!parsed||parsed.unit!==spec[2]){lastDmm=NaN;$('dmmVal').textContent=String(result.reading||'—');$('dmmUnit').textContent='';dmmStatusText('读数缺少有效单位或单位不匹配;不计入统计','Reading has no valid matching unit; excluded from statistics');return;}
 const v=parsed.value;dmm.unit=parsed.unit;lastDmm=v;lastDmmAt=performance.now();const display=si(v,dmm.unit),split=display.lastIndexOf(' ');$('dmmVal').textContent=display.slice(0,split);$('dmmUnit').textContent=display.slice(split+1)+(mode.endsWith('_AC')?' ~':mode.endsWith('_DC')?' ⎓':'');
 dmm.buf.push(v);if(dmm.buf.length>400)dmm.buf.shift();dmm.mx=Math.max(dmm.mx,v);dmm.mn=Math.min(dmm.mn,v);dmm.sum+=v;dmm.n++;
 const rows=$('dmmTable').rows;[dmm.mx,dmm.mn,dmm.sum/dmm.n].forEach((v,i)=>rows[i].cells[1].textContent=si(v,dmm.unit));rows[3].cells[1].textContent=dmm.n;
 $('dmmBar').style.width='0%';dmmStatusText('样本 '+dmm.n+' · 未回读硬件量程,量程条停用','Samples '+dmm.n+' · Hardware range unavailable; range bar disabled');drawTrend();}
async function dmmPoll(){if(replayActive||dmm.busy||dmm.switching||(!$('ws-dmm').classList.contains('active')&&!(st.logger.on&&st.logger.src==='DMM'))||st.conn!=='open')return;dmm.busy=true;const epoch=dmm.epoch;
 try{const result=await send('dmm_snapshot');if(epoch===dmm.epoch&&!dmm.switching)applyDmmSnapshot(result);}catch(e){lastDmmRange=null;renderDmmRangeState();lastDmm=NaN;$('dmmVal').textContent='—';$('dmmStat').textContent=e.message;}finally{dmm.busy=false;}}
const tcv=$('trend'),tg=tcv.getContext('2d');
function drawTrend(){const [W,H,d]=fit(tcv);tg.setTransform(d,0,0,d,0,0);tg.fillStyle=TH.plot;tg.fillRect(0,0,W,H);tg.strokeStyle=TH.grid;tg.beginPath();for(let i=1;i<6;i++){tg.moveTo(0,i*H/6);tg.lineTo(W,i*H/6);}tg.stroke();if(dmm.buf.length<2)return;
  let lo=1e99,hi2=-1e99;for(const v of dmm.buf){if(v<lo)lo=v;if(v>hi2)hi2=v;}const span=Math.max(hi2-lo,1e-6);tg.strokeStyle=TH.dmm;tg.lineWidth=1.4;tg.beginPath();dmm.buf.forEach((v,i)=>{const x=i/400*W,y=H-((v-lo)/span*0.8+0.1)*H;i?tg.lineTo(x,y):tg.moveTo(x,y);});tg.stroke();tg.fillStyle=TH.muted;tg.font='13px Cascadia Mono,Consolas,monospace';drawText(tg,`趋势(最近 ${dmm.buf.length} 样本)· ${lo.toFixed(4)} ... ${hi2.toFixed(4)}`,10,18);}
$('dmmModes').onclick=async e=>{const b=e.target.closest('button');if(!b||dmm.switching)return;dmm.switching=true;dmm.epoch++;resetDmm();dmmStatusText('正在切换并回读确认...','Switching and verifying mode...');document.querySelectorAll('#dmmModes button').forEach(b=>b.disabled=true);
 try{const expected=meterMode(b.dataset.f);const result=await send('dmm_configure',{value:b.dataset.f});applyDmmSnapshot(result,expected);}catch(e){dmm.mode=null;document.querySelectorAll('#dmmModes button').forEach(b=>b.classList.remove('on'));$('dmmMode').textContent='—';$('dmmStat').textContent=e.message;err(e);}finally{dmm.switching=false;document.querySelectorAll('#dmmModes button').forEach(b=>b.disabled=false);}};
// Range/REL readback is not implemented; do not imply successful operation with a highlighted button.
for(const id of ['dmmAuto','dmmRange','dmmRel']){$(id).disabled=true;$(id).title='量程/REL 回读尚未实现 / Range and REL readback not implemented';}
renderDmmRangeState();
addEventListener('hds-language-change',()=>renderDmmRangeState());
$('dmmClear').onclick=resetDmm;
setInterval(dmmPoll,500);

/* ===== interaction ===== */
$('wsTabs').onclick=e=>{const b=e.target.closest('button');if(!b)return;document.querySelectorAll('#wsTabs button').forEach(x=>x.classList.toggle('active',x===b));document.querySelectorAll('.ws').forEach(w=>w.classList.toggle('active',w.id==='ws-'+b.dataset.ws));if(b.dataset.ws==='scope')markDirty(true);notifyView();};
$('dtabs').onclick=e=>{const b=e.target.closest('button[data-d]');if(!b)return;document.querySelectorAll('#dtabs button').forEach(x=>x.classList.toggle('active',x===b));document.querySelectorAll('.dpane').forEach(p=>p.classList.toggle('active',p.id==='d-'+b.dataset.d));markDirty(true);lastMeas=-1e9;};
document.addEventListener('click',e=>{const b=e.target.closest('button');if(b)b.blur();});   // keep Space for Run/Stop, never re-fires a focused button
let runCommandPending=false;
$('btnRun').onclick=()=>{if(!replayActive)setDisplayFrozen(!displayFrozen);};
$('btnAuto').onclick=async()=>{const b=$('btnAuto');if(b.disabled||!st.pcAutoSafe)return;b.disabled=true;b.textContent='AUTO...';
 try{const r=await send('autoset');if(r?.mode!=='native'||!r.head)throw new Error(HDSI18n.language==='en'?'Restart the backend to enable native AUTO':'请重启后端以启用原生 AUTO');
 holdSyncUntil=0;persistBuf=[];if(r.frame_base64){const raw=atob(r.frame_base64),u=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)u[i]=raw.charCodeAt(i);onFrame(u.buffer);if(frame)syncFromHead(frame.head);}else if(frame&&frame.t>=Date.now()/1000-2)syncFromHead(frame.head);
 }catch(e){err(e);alert((HDSI18n.language==='en'?'Native AUTO: ':'原生 AUTO: ')+e.message);}
 finally{b.disabled=replayActive||!st.pcAutoSafe;b.textContent='AUTO';}
};
// JPEG export of the displayed PC waveform, not the instrument's unverified BMP command.
$('btnShot').onclick=async()=>{
 if(!frame){alert('尚无波形数据,请连接设备或模拟器后再截屏。');return;}
 const button=$('btnShot');button.disabled=true;
 try{
  draw();
  const image=document.createElement('canvas');image.width=cv.width;image.height=cv.height+90;
  const ctx=image.getContext('2d');ctx.fillStyle=TH.plot;ctx.fillRect(0,0,image.width,image.height);
  ctx.drawImage(cv,0,40);ctx.fillStyle=TH.text;ctx.font='16px Segoe UI';
  drawText(ctx,'HDS Studio | '+((frame.recordingDevice||st.idn)?.model||'Unknown')+' | '+new Date().toISOString(),14,25);
  ctx.font='13px Segoe UI';
  drawText(ctx,st.ch.map(c=>c.name+' '+si(c.vdiv,'V')+'/div '+c.probe+'X').join(' | ')+' | Time '+si(frame.head.timebase,'s')+'/div',14,image.height-20);
  const blob=await new Promise((resolve,reject)=>image.toBlob(b=>b?resolve(b):reject(new Error('JPEG encoding failed')),'image/jpeg',.95));
  if(blob.type!=='image/jpeg')throw new Error('Browser did not produce JPEG');
  download('hds_screen_'+stamp()+'.jpg',blob);
 }catch(e){err(e);alert('截屏失败: '+e.message);}finally{button.disabled=false;}
};
$('btnCsv').onclick=exportCsv;
function setTheme(t){const r=document.documentElement;r.dataset.theme=t;localStorage.setItem('hds-theme',t);loadTheme();$('btnTheme').textContent=t==='light'?'☀ 白天':'☾ 夜晚';$('btnTheme').title=t==='light'?'当前白天模式 — 点击切换到夜晚(黑白灰)':'当前夜晚模式 — 点击切换到白天';buildMeas();rail();refPane();markDirty(true);}
$('btnTheme').onclick=()=>setTheme(document.documentElement.dataset.theme==='light'?'':'light');
/* ===== auto-fit layout =====
   The UI is designed at 1700×960 (two-column rail) / 1400×960 (single column). fitLayout() scales the whole #app
   with a CSS transform so that design fits the window, and picks the column mode. transform (not CSS zoom) keeps
   getBoundingClientRect/clientX in the same coordinate space, so canvas hit-testing needs no special casing.
   Prefs: hds-zoom = 'auto' | number ; hds-cols = 'auto' | 'one' | 'two'. */
// Auto mode starts afresh on each launch; manual zoom applies to this session only.
const DESIGN={two:1560,one:1180},ZOOMS=[0.5,0.6,0.7,0.8,0.9,1,1.1,1.25,1.4];
let curZoom=1,manualZoom=null,layoutQueued=false;
function queueLayout(){if(layoutQueued)return;layoutQueued=true;requestAnimationFrame(()=>{layoutQueued=false;fitLayout();});}
function fitLayout(){
  const vw=innerWidth,vh=innerHeight,cp=localStorage.getItem('hds-cols')||'auto';
  // Keep paired channel controls in auto mode: stacking doubles their height.
  const cols=cp==='one'?'one':'two';
  $('ws-scope').classList.toggle('one-col',cols==='one');
  const app=$('app'),railEl=$('rail');
  const apply=z=>{curZoom=z;app.style.zoom='';app.style.transform=`scale(${z})`;app.style.width=(vw/z)+'px';app.style.height=(vh/z)+'px';};
  let z=manualZoom??Math.min(1.25,vw/DESIGN[cols],vh/890);
  apply(z);
  if(manualZoom===null&&!$('ws-scope').classList.contains('rail-collapsed')&&!$('ws-scope').classList.contains('rail-narrow')){
    for(let pass=0;pass<3;pass++){
      if(railEl.scrollHeight<=railEl.clientHeight+2)break;
      const header=document.querySelector('header');
      const requiredH=header.offsetHeight+railEl.scrollHeight+4;
      const next=Math.min(z,vh/requiredH);
      if(Math.abs(next-z)<0.001)break;
      z=next;apply(z);
    }
  }
  const pct=Math.round(z*100)+'%';
  $('btnZoomAuto').classList.toggle('on',manualZoom===null);
  $('btnZoomAuto').textContent=(manualZoom===null?(HDSI18n.language==='en'?'Auto ':'自动 '):'')+pct;
  $('btnZoomAuto').title='按窗口大小重新适配;启动时默认自动';
  $('btnZoomIn').title='放大(手动模式可能需要滚动)';
  $('btnZoomOut').title='缩小';
  markDirty(false);
}
function stepZoom(d){manualZoom=ZOOMS[Math.min(ZOOMS.length-1,Math.max(0,nearestIdx(ZOOMS,curZoom)+d))];fitLayout();}
$('btnZoomIn').onclick=()=>stepZoom(1);$('btnZoomOut').onclick=()=>stepZoom(-1);
$('btnZoomAuto').onclick=()=>{manualZoom=null;fitLayout();};
addEventListener('resize',queueLayout);
queueLayout();
document.addEventListener('keydown',e=>{if(e.target.matches('[data-pc-invert]')&&['Enter',' '].includes(e.key)){e.preventDefault();A.inv(Number(e.target.dataset.pcInvert));return;}if(e.target.closest('input,select,textarea,[role=separator]')||e.ctrlKey||e.altKey||e.metaKey)return;const k=e.key;
  if(k===' '){e.preventDefault();$('btnRun').click();}else if(k==='a'||k==='A')$('btnAuto').click();else if(k==='c'||k==='C')A.cur();else if(k==='1'||k==='2')sel(+k-1);
  else if(k==='r'||k==='R'){if(!e.repeat){if(e.shiftKey)A.refClear();else freezeRef(st.ch[st.sel].name);}}else if(k==='ArrowLeft'){e.preventDefault();A.tdiv(-1);}else if(k==='ArrowRight'){e.preventDefault();A.tdiv(1);}else if(k==='ArrowUp'){e.preventDefault();scaleSelected(-1);}else if(k==='ArrowDown'){e.preventDefault();scaleSelected(1);}});
// Horizontal device position is integer divisions per the current protocol contract.
// Drag previews only the marker/readout; send one command on release, not one per mousemove.
let horizontalDrag=null,horizontalWheelAt=0;
function horizontalMarkerHit(x,y){const G=geo(),tx=Math.max(PL+7,Math.min(PL+G.pw-7,G.cx+st.hpos*G.pw/XDIV));return y>=0&&y<=PT&&Math.abs(x-tx)<=15;}
function beginHorizontal(e){if(e.button!==0)return;e.preventDefault();horizontalDrag={x:e.clientX,base:st.hpos,pixelsPerDiv:geo().pw/XDIV};cv.style.cursor='ew-resize';}
function horizontalPreview(e){if(!horizontalDrag)return;st.hpos=horizontalDrag.base+Math.round((e.clientX-horizontalDrag.x)/horizontalDrag.pixelsPerDiv);const el=$('horizontalPosition');if(el)el.textContent=st.hpos+' div';holdSyncUntil=performance.now()+700;markDirty(false);}
function finishHorizontal(){if(!horizontalDrag)return;const start=horizontalDrag.base;horizontalDrag=null;cv.style.cursor='crosshair';if(st.hpos!==start){channelControls.put('horizontal','set_h_offset',{value:st.hpos});rail();}}
function horizontalWheel(e,kind){e.preventDefault();e.stopPropagation();if(!e.deltaY)return;const now=performance.now();if(now-horizontalWheelAt<80)return;horizontalWheelAt=now;const step=e.deltaY>0?1:-1;if(kind==='position')A.hpos(step);else A.tdiv(step);}
let channelWheelKey='',channelWheelAt=-Infinity;
$('rail').addEventListener('wheel',e=>{
 const field=e.target.closest('[data-channel-wheel]');
 if(field){
  if(e.ctrlKey||e.metaKey)return; // Preserve browser zoom gestures.
  e.preventDefault();e.stopPropagation();if(!e.deltaY)return;
  const k=Number(field.dataset.channel),kind=field.dataset.channelWheel,key=k+':'+kind,now=performance.now();
  if(key===channelWheelKey&&now-channelWheelAt<80)return;
  channelWheelKey=key;channelWheelAt=now;
  if(kind==='scale')A.scale(k,e.deltaY>0?1:-1);
  else {const step=e.shiftKey?1:5;const codes=Math.round(st.ch[k].off*CODES_PER_DIV)+(e.deltaY<0?step:-step);
   st.ch[k].off=codes/CODES_PER_DIV;rail();A.offsetAbs(k);}
  return;
 }
 if(e.target.closest('#horizontalPosition'))horizontalWheel(e,'position');else if(e.target.closest('#timebaseValue'))horizontalWheel(e,'time');
},{passive:false});
$('rail').addEventListener('mousedown',e=>{if(e.target.closest('#horizontalPosition'))beginHorizontal(e);});
$('rail').addEventListener('dblclick',e=>{if(e.target.closest('#horizontalPosition')){e.preventDefault();A.hpos(0);}});
cv.addEventListener('dblclick',e=>{const r=cv.getBoundingClientRect();if(horizontalMarkerHit(e.clientX-r.left,e.clientY-r.top))A.hpos(0);});
cv.addEventListener('wheel',e=>{const r=cv.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;if(horizontalMarkerHit(x,y)){horizontalWheel(e,'position');return;}const axis=cursorHit(x,y);if(axis){e.preventDefault();A.curNudge(axis,e.deltaY>0?1:-1);return;}e.preventDefault();const d=e.deltaY>0?1:-1;if(e.shiftKey)A.tdiv(d);else scaleSelected(d);},{passive:false});
let drag=null;
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
cv.addEventListener('mousedown',e=>{const r=cv.getBoundingClientRect(),G=geo(),x=e.clientX-r.left,y=e.clientY-r.top,dy=G.ph/YDIV;
  if(e.button!==0)return;
  if(triggerHit(x,y)&&!replayActive&&!triggerLevelPending){const p=triggerMarker();triggerGrab={k:p.k,vdiv:p.c.vdiv,off:p.c.off,inv:Boolean(p.c.inv)!==Boolean(pcInverted[p.k]),base:p.level,grabY:y-p.y,moved:false};st.trig.src=p.k;st.trig.level=p.level;drag='trig';cv.style.cursor='ns-resize';e.preventDefault();return;}
  if(horizontalMarkerHit(x,y)){beginHorizontal(e);return;}
  if(legendRect&&x>=legendRect.x&&x<=legendRect.x+legendRect.w&&y>=legendRect.y&&y<=legendRect.y+legendRect.h){drag='legend';legendGrab={x:x-legendRect.x,y:y-legendRect.y};return;}
  const hit=cursorHit(x,y);if(hit){drag=hit;if(isXYMode(st.cur.mode))beginXYGrab(hit,x,y);return;}                                   // cursors win over everything else
  const hits=pickTrace(x,y);if(hits.length){const previous=st.activeTrace;const t=e.altKey?hits[(hits.findIndex(t=>t.id===previous)+1)%hits.length]:hits[0];selectTrace(t.id);traceDrag={id:t.id,startY:e.clientY,startOff:t.off,moved:false};drag='trace';cv.style.cursor='grabbing';return;}

  drag=null;});
cv.addEventListener('mousemove',e=>{const r=cv.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top,fx=(x-PL)/(r.width-PL-PR);st.hover=fx>=0&&fx<=1?fx:null;markDirty(false);
  if(horizontalDrag||horizontalMarkerHit(x,y)){cv.style.cursor='ew-resize';cv.title='水平位置:左右拖动或滚轮调整,双击归零';return;}
  if(!drag&&triggerHit(x,y)){cv.style.cursor='ns-resize';cv.title='Trigger level';return;}
  if(!drag&&legendRect&&x>=legendRect.x&&x<=legendRect.x+legendRect.w&&y>=legendRect.y&&y<=legendRect.y+legendRect.h){cv.style.cursor='grab';return;}
  if(!drag){hoverCursor=cursorHit(x,y);traceHover=pickTrace(x,y)[0]||null;cv.style.cursor=hoverCursor?(isXYMode(st.cur.mode)?'move':hoverCursor[0]==='x'?'ew-resize':'ns-resize'):traceHover?'grab':'crosshair';cv.title=traceHover?traceHover.id+':点击选中,上下拖动;重叠时 Alt+点击轮选':'';status();}});
cv.addEventListener('mouseleave',()=>{st.hover=null;hoverCursor=null;markDirty(false);status();});
window.addEventListener('mousemove',e=>{if(horizontalDrag){horizontalPreview(e);return;}if(!drag)return;markDirty(false);const r=cv.getBoundingClientRect(),G=geo(),fx=(e.clientX-r.left-PL)/G.pw,dy=G.ph/YDIV,C=st.cur;
  if(drag==='legend'&&legendRect){const bw=Math.max(1,G.pw-legendRect.w),bh=Math.max(1,G.ph-legendRect.h);C.legendPos={x:clamp((e.clientX-r.left-legendGrab.x-PL)/bw,0,1),y:clamp((e.clientY-r.top-legendGrab.y-PT)/bh,0,1)};cv.style.cursor='grabbing';return;}
  if(isXYMode(C.mode)&&xyGrab&&/^[xy][1-4]$/.test(drag)){moveXYGrab(e.clientX-r.left,e.clientY-r.top,C.link||e.altKey);updCurTable();return;}
  if(/^x[1-4]$/.test(drag)){moveXCursor(drag,clamp(fx,0,1),C.link||e.altKey);updCurTable();return;}
  if(/^y[1-4]$/.test(drag)){moveYCursor(drag,clamp((G.cy-(e.clientY-r.top))/dy,-4,4),C.link||e.altKey);updCurTable();return;}
  if(drag==='trace'&&traceDrag){const t=plotTraces().find(t=>t.id===traceDrag.id);if(!t)return;const delta=(e.clientY-traceDrag.startY)/dy;if(Math.abs(e.clientY-traceDrag.startY)>2)traceDrag.moved=true;if(!traceDrag.moved)return;t.obj.off=traceDrag.startOff-delta;if(t.kind==='live')holdSyncUntil=performance.now()+1000;return;}
  holdSyncUntil=performance.now()+700;
  if(drag==='trig'&&triggerGrab){const q=triggerGrab;if(!(dy>0)||!Number.isFinite(q.vdiv)||q.vdiv<=0)return;const y=clamp(e.clientY-r.top-q.grabY,PT,PT+G.ph);st.trig.level=((G.cy-y)/dy-q.off)*q.vdiv*(q.inv?-1:1);q.moved=true;}
  else st.ch[st.sel].off+=-e.movementY/dy;rail();});
window.addEventListener('mouseup',()=>{
 if(horizontalDrag){finishHorizontal();return;}
 if(drag==='trig'&&triggerGrab){const q=triggerGrab;triggerGrab=null;if(q.moved)A.tlevelAbs();}
 if(drag==='trace'&&traceDrag&&traceDrag.moved){const t=plotTraces().find(t=>t.id===traceDrag.id);if(t){if(t.kind==='live'){t.obj.off=Math.round(t.obj.off*CODES_PER_DIV)/CODES_PER_DIV;A.offsetAbs(t.k);rail();}else if(t.kind==='ref')refsChanged();else mathPane();}}
 xyGrab=null;traceDrag=null;drag=null;cv.style.cursor='crosshair';markDirty(false);});
window.addEventListener('blur',()=>{if(triggerGrab){st.trig.level=triggerGrab.base;triggerGrab=null;}if(horizontalDrag){st.hpos=horizontalDrag.base;horizontalDrag=null;rail();}xyGrab=null;traceDrag=null;drag=null;markDirty(false);});


/* ===== main loop ===== */
let lastMeas=-1e9;
function loop(now){const scopeActive=$('ws-scope').classList.contains('active');const persistAging=Boolean(st.disp.persist&&st.disp.persist!==99&&persistBuf.length>0);
  if(scopeActive&&(plotDirty||persistAging)){draw();plotDirty=false;}
  if(now-lastMeas>200){lastMeas=now;if(scopeActive&&measDirty){drawFFT();updMeas();if($('d-cur').classList.contains('active'))updCurTable();measDirty=false;}}
  requestAnimationFrame(loop);}
loadTheme();setTheme(localStorage.getItem('hds-theme')==='light'?'light':'');
rail();buildMeas();mathPane();refPane();logPane();setRunBtn();connect();requestAnimationFrame(loop);
/* deep links / dev hooks:  #cur=track&src=CH2&dock=cur&math=CH1-CH2 */
{const hp=new URLSearchParams(location.hash.slice(1));if(hp.get('theme'))setTheme(hp.get('theme')==='light'?'light':'');if(hp.get('src'))A.curSrc(hp.get('src'));if(hp.get('cur'))A.curMode(hp.get('cur'));if(hp.get('math'))A.mathMode(hp.get('math'));
 if(hp.get('dock')){const b=document.querySelector(`#dtabs button[data-d="${hp.get('dock')}"]`);if(b)b.click();}}

addEventListener("hds-language-change",()=>{connPill();status();queueLayout();});

function setPlaybackMode(active){if(active){displayFrozen=false;document.body.classList.remove('view-frozen');}replayActive=active;if(active){offsetPreviews.fill(null);channelControls.cancel();}document.body.classList.toggle('playback-active',active);connPill();markDirty(true);}
function showRecordedPacket(packet){setPlaybackMode(true);persistBuf=[];onFrame(packet,true);updMeas();}
function returnToLive(){displayFrozen=false;document.body.classList.remove('view-frozen');setPlaybackMode(false);persistBuf=[];if(latestLivePacket)onFrame(latestLivePacket,true);connPill();markDirty(true);}
document.addEventListener('click',e=>{if(!replayActive&&!displayFrozen)return;if(e.target.closest('[data-pc-invert],#railCollapse'))return;if(displayFrozen&&e.target.closest('#btnRun'))return;if(e.target.closest('#rail,#btnRun,#btnAuto,#dmmModes,#dmmAuto,#dmmRange,#dmmRel,#scpiSend')){e.preventDefault();e.stopImmediatePropagation();}},true);
document.addEventListener('keydown',e=>{if(!replayActive&&!displayFrozen)return;if(displayFrozen&&e.key===' ')return;if(e.target.closest('input,select,textarea'))return;if([' ','a','A','s','S','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();e.stopImmediatePropagation();}},true);
cv.addEventListener('wheel',e=>{if(!replayActive&&!displayFrozen)return;const r=cv.getBoundingClientRect();if(!cursorHit(e.clientX-r.left,e.clientY-r.top)){e.preventDefault();e.stopImmediatePropagation();}}, {capture:true,passive:false});
cv.addEventListener('mousedown',e=>{if(!replayActive)return;const r=cv.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;if(!cursorHit(x,y)&&!(legendRect&&x>=legendRect.x&&x<=legendRect.x+legendRect.w&&y>=legendRect.y&&y<=legendRect.y+legendRect.h)){e.preventDefault();e.stopImmediatePropagation();}},true);
