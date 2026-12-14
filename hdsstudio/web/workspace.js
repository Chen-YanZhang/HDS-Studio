/* Compact workspace: sidebar disclosure, command status, dock size, history and analysis. */
'use strict';
(() => {
const L=(zh,en)=>HDSI18n.language==='en'?en:zh;
const scope=$('ws-scope'),dock=document.querySelector('.dock');
function compactRail(){
 const rail=$('rail');
 // Keep the original paired cards. No disclosure wrappers or full-width stacking.
 for(const b of rail.querySelectorAll('button')){if((b.getAttribute('onclick')||'').includes('A.tmode(')&&triggerModePending){b.disabled=true;b.title=HDSI18n.language==='en'?'Waiting for trigger mode readback':'\u7b49\u5f85\u89e6\u53d1\u6a21\u5f0f\u56de\u8bfb';}}
 // Capabilities are explicit: leave verified operations enabled, mark unverified ones.
 const avgDisabled=st.capabilities?!st.capabilities.acquire_average:st.transport!=='sim';
 const singleDisabled=st.capabilities?!st.capabilities.single_rearm:st.transport!=='sim';
 const en=HDSI18n.language==='en';
 for(const b of rail.querySelectorAll('button')){
  const action=b.getAttribute('onclick')||'';
  if(avgDisabled&&(action.includes("A.acq('Average')")||action.includes('A.avg('))){
   const known=st.idn?.model?.toUpperCase()==='HDS242'&&st.idn?.firmware?.toUpperCase()==='V6.1.0';
   const reason=st.capabilities?.reasons?.acquire_average?.[en?'en':'zh']||(known?L('HDS242 \u5f53\u524d\u56fa\u4ef6\u4e0d\u53ef\u7528','Unavailable on HDS242 current firmware'):L('\u5f53\u524d\u578b\u53f7 / \u56fa\u4ef6\u5f85\u9a8c\u8bc1','Current model / firmware not verified'));
   b.disabled=true;b.classList.remove('on');b.title=reason;
   if(action.includes("A.acq('Average')")){const card=b.closest('.card');if(card&&!card.querySelector('.average-support-note')){const note=document.createElement('p');note.className='hint average-support-note';note.textContent='Average: '+reason;note.style.margin='4px 0';card.append(note);}}
  }
  if(singleDisabled&&action.includes("A.tmode('Single')")){b.disabled=true;b.title=st.capabilities?.reasons?.single_rearm?.[en?'en':'zh']||L('\u5c1a\u672a\u5b8c\u6210\u771f\u673a\u9a8c\u8bc1','Not verified on the physical device');}
 }
 const paneRow=rail.querySelector('.pane-row');if(paneRow&&!paneRow.contains(railToggle))paneRow.append(railToggle);
 if(typeof syncRailToggle==='function')syncRailToggle();
}
const oldRail=rail;rail=function(){oldRail();compactRail();};

// Unified request state is explicit; "reply" alone is not advertised as verified.
const controlState=document.createElement('div');controlState.id='requestStatus';controlState.setAttribute('role','status');$('rail').before(controlState);controlState.hidden=true;
const requests=new Map();let latestFailure='',lastResult='',sequence=0;
function renderRequests(){
 const list=[...requests.values()];controlState.hidden=!list.length&&!latestFailure&&!lastResult;
 controlState.className=latestFailure?'failed':list.length?'pending':'confirmed';
 const text=list.length?L('等待回读','Waiting for readback')+' · '+list.map(x=>x.label).join(' / '):latestFailure||lastResult;
 controlState.textContent=text;
 setRunBtn();
}
const baseSend=send;
send=async function(cmd,args={}){
  const changing=(cmd.startsWith('set_')&&cmd!=='set_view')||['run','stop','single','autoset','dmm_configure'].includes(cmd);
 if(!changing)return baseSend(cmd,args);
 const id=++sequence,label=cmd.replace(/^set_/,'')+(args.ch?' CH'+args.ch:'');requests.set(id,{label});latestFailure='';lastResult='';renderRequests();
 try{const result=await baseSend(cmd,args);
  const actual=(cmd.startsWith('set_')&&st.transport!=='sim')||result?.confirmed===true||result?.verification==='stable-readback';
  lastResult=label+' · '+(actual?L('回读已确认','Readback confirmed'):L('请求已处理,状态以回读为准','Request handled; actual state follows readback'));
  return result;
 }catch(e){latestFailure=label+' · '+L('失败:','Failed: ')+e.message;throw e;}
 finally{requests.delete(id);renderRequests();if(!requests.size&&!latestFailure)setTimeout(()=>{if(!requests.size){lastResult='';renderRequests();}},2500);}
};

// Bottom dock: manual resize in logical layout pixels, not hard-coded CSS viewport pixels.
let dockHeight=260;try{dockHeight=Number(localStorage.getItem('hds-dock-height'))||260;}catch{}
let collapsed=false,dockDrag=null,dockManual=!!localStorage.getItem('hds-dock-height');
const grip=document.createElement('div');grip.id='dockGrip';grip.tabIndex=0;grip.setAttribute('role','separator');grip.setAttribute('aria-orientation','horizontal');dock.prepend(grip);
const toggle=document.createElement('button');toggle.id='dockCollapse';toggle.className='btn sm';$('dtabs').append(toggle);
function fitDock(){if(!dockManual&&!collapsed)dockHeight=$('d-cur').classList.contains('active')?325:260;const available=scope.clientHeight;const max=Math.max(100,available-220);dockHeight=Math.max(100,Math.min(max,dockHeight));scope.style.setProperty('--dock-height',(collapsed?44:dockHeight)+'px');dock.classList.toggle('dock-collapsed',collapsed);toggle.textContent=collapsed?L('展开','Expand'):L('收起','Collapse');grip.title=L('拖动调整分析区高度,双击恢复','Drag to resize analysis pane; double-click to reset');grip.setAttribute('aria-label',grip.title);grip.setAttribute('aria-valuenow',String(Math.round(dockHeight)));}
toggle.onclick=e=>{e.stopPropagation();collapsed=!collapsed;fitDock();};
grip.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();dockManual=true;collapsed=false;dockDrag={y:e.clientY,height:dockHeight};grip.setPointerCapture(e.pointerId);};
grip.onpointermove=e=>{if(!dockDrag)return;dockHeight=dockDrag.height-(e.clientY-dockDrag.y)/(curZoom||1);fitDock();};
grip.onpointerup=e=>{dockDrag=null;if(grip.hasPointerCapture(e.pointerId))grip.releasePointerCapture(e.pointerId);localStorage.setItem('hds-dock-height',String(dockHeight));};
grip.ondblclick=()=>{dockManual=false;collapsed=false;localStorage.removeItem('hds-dock-height');fitDock();};
grip.onkeydown=e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();e.stopPropagation();collapsed=false;dockHeight+=e.key==='ArrowUp'?20:-20;fitDock();localStorage.setItem('hds-dock-height',String(dockHeight));}};
$('dtabs').addEventListener('click',e=>{if(e.target.closest('[data-d]')){collapsed=false;fitDock();}});
addEventListener('resize',()=>setTimeout(fitDock,120));

// Right settings sidebar: manual width resize & expand/collapse, symmetric with bottom dock.
const railEl=$('rail');
let railWidth=640;try{railWidth=Number(localStorage.getItem('hds-rail-width'))||640;}catch{}
let railCollapsed=false,railDrag=null,railManual=!!localStorage.getItem('hds-rail-width');
const railGrip=document.createElement('div');railGrip.id='railGrip';railGrip.tabIndex=0;railGrip.setAttribute('role','separator');railGrip.setAttribute('aria-orientation','vertical');railEl.before(railGrip);
const railToggle=document.createElement('button');railToggle.id='railCollapse';railToggle.className='btn sm';
function syncRailToggle(){railToggle.textContent=railCollapsed?L('展开','Expand'):L('收起','Collapse');const tip=railCollapsed?L('展开右侧设置栏','Expand settings sidebar'):L('收起右侧设置栏','Collapse settings sidebar');railToggle.title=tip;railToggle.setAttribute('aria-label',tip);railToggle.setAttribute('aria-expanded',String(!railCollapsed));}
function fitRail(){
 if(!railManual&&!railCollapsed)railWidth=scope.classList.contains('one-col')?350:640;
 const available=scope.clientWidth;const max=available>0?Math.max(260,available-360):800;
 railWidth=Math.max(260,Math.min(max,railWidth));
 scope.style.setProperty('--rail-width',railWidth+'px');
 scope.classList.toggle('rail-collapsed',railCollapsed);
 scope.classList.toggle('rail-narrow',!railCollapsed&&railWidth<520);
 syncRailToggle();
 railGrip.title=L('拖动调整右栏宽度,双击恢复','Drag to resize sidebar; double-click to reset');
 railGrip.setAttribute('aria-label',railGrip.title);
 railGrip.setAttribute('aria-valuenow',String(Math.round(railWidth)));
 markDirty(true);
}
railToggle.onclick=e=>{e.stopPropagation();railCollapsed=!railCollapsed;fitRail();};
railGrip.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();railManual=true;railCollapsed=false;railDrag={x:e.clientX,width:railWidth};railGrip.setPointerCapture(e.pointerId);};
railGrip.onpointermove=e=>{if(!railDrag)return;railWidth=railDrag.width-(e.clientX-railDrag.x)/(curZoom||1);fitRail();};
railGrip.onpointerup=e=>{railDrag=null;if(railGrip.hasPointerCapture(e.pointerId))railGrip.releasePointerCapture(e.pointerId);localStorage.setItem('hds-rail-width',String(Math.round(railWidth)));};
railGrip.ondblclick=()=>{railManual=false;railCollapsed=false;localStorage.removeItem('hds-rail-width');fitRail();};
railGrip.onkeydown=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();e.stopPropagation();railManual=true;railCollapsed=false;railWidth+=e.key==='ArrowLeft'?20:-20;fitRail();localStorage.setItem('hds-rail-width',String(Math.round(railWidth)));}};
addEventListener('resize',()=>setTimeout(fitRail,120));
addEventListener('hds-rail-reset',()=>{railManual=false;railCollapsed=false;fitRail();});

// Scope timeline uses the SAME playback controller as RECORD, never a second competing player.
const timeline=document.createElement('div');timeline.id='scopeTimeline';timeline.innerHTML='<button id="timelinePrev" class="btn sm">◀</button><input id="timelineSeek" type="range" min="0" max="0" value="0"><button id="timelineNext" class="btn sm">▶</button><span id="timelineLabel"></span><button id="timelineLatest" class="btn sm"></button><button id="timelineLive" class="btn sm"></button>';
document.querySelector('.plotwrap').append(timeline);
let history={selected:null,index:0,active:false};
function updateTimeline(detail){if(detail)history=detail;const f=history.selected;const count=f?.frames||0;const active=history.active&&count>0;
 $('timelineSeek').max=String(Math.max(0,count-1));$('timelineSeek').value=String(history.index||0);$('timelineSeek').disabled=!count;
 $('timelinePrev').disabled=!count;$('timelineNext').disabled=!count;
 $('timelineLatest').textContent=L('打开最近录制','Open latest recording');$('timelineLive').textContent=L('返回实时','Return to live');$('timelineLive').disabled=!replayActive&&!displayFrozen;
 $('timelineLabel').textContent=active?`${L('历史','History')} ${history.index+1}/${count} · ${f.name}`:L('实时 · 可打开已保存录制回看','Live · open a saved recording to review');
 $('timelineSeek').setAttribute('aria-label',L('录制时间轴','Recording timeline'));
}
$('timelinePrev').onclick=()=>HDSRecords.seek(history.index-1);$('timelineNext').onclick=()=>HDSRecords.seek(history.index+1);
$('timelineSeek').oninput=e=>HDSRecords.seek(Number(e.target.value));$('timelineLive').onclick=()=>HDSRecords.live();
$('timelineLatest').onclick=async()=>{try{await HDSRecords.openLatest();document.querySelector('#wsTabs [data-ws=scope]').click();}catch(e){err(e);}};
addEventListener('hds-record-state',e=>updateTimeline(e.detail));

// Measurement quality: explicit advisory, not a fabricated accuracy rating.
const quality=document.createElement('div');quality.id='measurementQuality';$('d-meas').prepend(quality);
function qualityText(){if(!frame)return L('等待数据','Waiting for data');const notes=[];
 if(frame.head.datatype?.toLowerCase()==='screen')notes.push(L('屏幕派生数据,非连续原始 ADC 记录','Screen-derived data, not continuous raw ADC acquisition'));
 if(frame.clip.some(c=>c[0]+c[1]>0))notes.push(L('检测到削顶','Clipping detected'));
 const measured=lastMeasVals[st.sel];if(measured&&measured.Period&&frame.T/measured.Period<3)notes.push(L('可见周期不足 3 个','Fewer than 3 visible periods'));
 notes.push(L('边沿插值不增加采样精度','Edge interpolation does not increase sample resolution'));
 return notes.join(' · ');
}
setInterval(()=>{if(!quality.isConnected)$('d-meas').prepend(quality);quality.textContent=qualityText();updateTimeline();renderRequests();},700);

// Decoder workspace: logic threshold preview is available; UART decoding is hard-gated
// until independent samples and accurate time metadata are explicitly available.
let decodeHeld=null,decodeResult=null,decodeSelection=null,decodeSignature='',decodeLast=null;
const pane=$('d-decode');
function buildDecode(){pane.innerHTML=`<div class="decode-controls"><label>${L('源','Source')}<select id="decodeSource"><option>CH1</option><option>CH2</option></select></label><label>${L('门限 V','Threshold V')}<input id="decodeThreshold" type="number" value="1.65" step="0.05"></label><label>${L('迟滞 V','Hysteresis V')}<input id="decodeBand" type="number" value="0.05" step="0.01" min="0"></label><label>Baud<input id="decodeBaud" type="number" value="9600" min="1"></label><button class="btn sm" id="decodeHold">${L('固定当前帧','Hold frame')}</button><button class="btn sm" id="decodeFollow">${L('跟随显示','Follow view')}</button><button class="btn sm" id="decodeUart">UART 8N1</button></div><p id="decodeQuality" role="status"></p><canvas id="logicLane"></canvas><table class="decode-table"><thead><tr><th>#</th><th>${L('起点 s','Start s')}</th><th>${L('终点 s','End s')}</th><th>HEX</th><th>ASCII</th><th>${L('状态','Status')}</th></tr></thead><tbody id="packetRows"></tbody></table>`;
 for(const id of ['decodeSource','decodeThreshold','decodeBand','decodeBaud'])$(id).oninput=()=>{decodeResult=null;decodeSelection=null;decodeSignature='';updateDecode();};
 $('decodeHold').onclick=()=>{if(!frame)return;decodeHeld=frame;decodeResult=null;decodeSignature='';updateDecode();};
 $('decodeFollow').onclick=()=>{decodeHeld=null;decodeResult=null;decodeSelection=null;decodeSignature='';updateDecode();};
 $('decodeUart').onclick=decodeUart;
}
function decodeData(){const f=decodeHeld||frame;if(!f)return null;const i=f.names.indexOf($('decodeSource').value);return i<0?null:{f,a:f.data[i]};}
function decodeAllowed(f){return f.sampleProvenance==='independent-adc'&&f.timingVerified===true;}
function updateDecode(){if(!$('d-decode').classList.contains('active'))return;const d=decodeData();$('decodeUart').disabled=!d||!decodeAllowed(d.f);
 if(!d){$('decodeQuality').textContent=L('该通道无数据','No data for this channel');return;}
 $('decodeQuality').textContent=(decodeHeld?L('固定帧 · ','Held frame · '):L('跟随显示 · ','Following view · '))+(decodeAllowed(d.f)?L('独立采样与时间基准已确认;仍需满足每比特至少 8 点','Independent samples and timing verified; at least 8 samples/bit required'):L('仅逻辑电平预览:当前屏幕派生数据未通过协议解码验证,字节解码禁用。','Logic-level preview only: screen-derived samples are not validated for protocol decoding. Byte decoding is disabled.'));
 const sig=[d.f.t,d.f._scaleSig,$('decodeSource').value,$('decodeThreshold').value,$('decodeBand').value].join('|');
 if(sig!==decodeSignature){decodeSignature=sig;decodeResult=null;decodeSelection=null;$('packetRows').replaceChildren();}
 let logic;try{logic=HDSLogic.levels(d.a,Number($('decodeThreshold').value),Number($('decodeBand').value));}catch(e){$('decodeQuality').textContent=e.message;return;}
 const c=$('logicLane'),[W,H,pixel]=fit(c),ctx=c.getContext('2d');ctx.setTransform(pixel,0,0,pixel,0,0);ctx.fillStyle=TH.plot;ctx.fillRect(0,0,W,H);ctx.strokeStyle=TH.grid;ctx.strokeRect(.5,.5,W-1,H-1);
 ctx.strokeStyle=st.ch[Number($('decodeSource').value.slice(2))-1].color;ctx.lineWidth=1.4;ctx.beginPath();for(let i=0;i<logic.length;i++){const x=i/Math.max(1,logic.length-1)*W,y=logic[i]?15:H-15;if(i){ctx.lineTo(x,logic[i-1]?15:H-15);ctx.lineTo(x,y);}else ctx.moveTo(x,y);}ctx.stroke();
 if(decodeResult)for(const [i,p] of decodeResult.packets.entries()){const x=p.start/Math.max(1,d.a.length-1)*W,x2=p.end/Math.max(1,d.a.length-1)*W;ctx.fillStyle=decodeSelection===i?'rgba(255,160,0,.4)':'rgba(128,128,128,.2)';ctx.fillRect(x,0,x2-x,H);ctx.fillStyle=TH.text;ctx.font='11px monospace';ctx.fillText(p.value===null?'?':p.value.toString(16).padStart(2,'0'),x+2,H/2);}
 decodeLast=d;
}
function decodeUart(){const d=decodeData();if(!d||!decodeAllowed(d.f))return;
 try{decodeResult=HDSLogic.uart(d.a,{dt:d.f.dt,baud:Number($('decodeBaud').value),threshold:Number($('decodeThreshold').value),band:Number($('decodeBand').value),independent:true});
 $('packetRows').replaceChildren();decodeResult.packets.forEach((p,i)=>{const tr=document.createElement('tr');tr.tabIndex=0;for(const text of [i+1,(d.f.t0+p.start*d.f.dt).toPrecision(6),(d.f.t0+p.end*d.f.dt).toPrecision(6),p.value===null?'—':'0x'+p.value.toString(16).padStart(2,'0'),p.value>=32&&p.value<=126?String.fromCharCode(p.value):'',p.error||'OK']){const td=document.createElement('td');td.textContent=text;tr.append(td);}tr.onclick=()=>{decodeSelection=i;if(d.f===frame){A.curMode('x');st.cur.x1=p.start/(d.a.length-1);st.cur.x2=p.end/(d.a.length-1);}updateDecode();};tr.onkeydown=e=>{if(e.key==='Enter')tr.click();};$('packetRows').append(tr);});updateDecode();
 }catch(e){$('decodeQuality').textContent=e.message;}
}
$('logicLane')?.addEventListener('click',()=>{});
setInterval(updateDecode,250);
addEventListener('hds-language-change',()=>{rail();fitDock();fitRail();updateTimeline();buildDecode();renderRequests();});
compactRail();fitLayout();fitDock();fitRail();updateTimeline();buildDecode();renderRequests();
})();
