/* Persistent recordings and offline playback. Device commands never originate here. */
'use strict';
(() => {
const token=document.querySelector('meta[name="hds-token"]').content;
const L=(zh,en)=>HDSI18n.language==='en'?en:zh;
const rec={storage:null,files:[],state:{active:false,frames:0,bytes:0,dropped:0},available:false,selected:null,index:0,playing:false,speed:1,timer:null,generation:0,busy:false,error:'',name:'',interval:0};
let recordAction='',recordFeedback=null,recordRevision=0;
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path,options={}){const response=await fetch(path,{...options,headers:{'X-HDS-Token':token,...options.headers},cache:'no-store'});
 if(!response.ok){let text;try{text=(await response.json()).error;}catch{text=response.statusText;}throw Error(text||'HTTP '+response.status);}return response;}
async function jsonApi(path,method='GET',body){return (await api(path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined})).json();}
const note=document.createElement('div');note.id='recordNotice';note.setAttribute('role','status');document.body.appendChild(note);
const banner=document.createElement('div');banner.id='playbackBanner';banner.hidden=true;
banner.innerHTML='<span></span><button class="btn sm" id="backToLive"></button>';
document.querySelector('.plotwrap').prepend(banner);
function fail(e){rec.error=e.message;note.textContent=rec.error;note.hidden=false;renderStatus();}
function clearError(){rec.error='';note.hidden=true;}
function selectedLabel(){return rec.selected?rec.selected.name:L('尚未打开录制','No recording opened');}
function render(){
 $('recordWorkspace').innerHTML=`<div class="library-title"><h2>${L('波形录制与回放','Waveform recording & playback')}</h2><span class="hint">${L('记录后端收到的完整波形帧,不是屏幕视频','Records received waveform frames, not a screen video')}</span></div>
 <div class="record-controls"><label>${L('名称','Name')}<input id="recordName" maxlength="100" value="${escape(rec.name)}" placeholder="${L('例如:电源启动测试','e.g. Supply startup test')}"></label><label>${L('保存间隔','Save interval')}<select id="recordInterval">${[[0,L('每个收到的帧','Every received frame')],[.5,'0.5 s'],[1,'1 s'],[5,'5 s'],[60,'60 s']].map(([v,t])=>`<option value="${v}" ${rec.interval===v?'selected':''}>${t}</option>`).join('')}</select></label><button class="btn run" id="recordStart">${L('开始录制','Start recording')}</button><button class="btn stop" id="recordStop">${L('停止并保存','Stop & save')}</button><button class="btn" id="recordOpenLatest">${L('打开最近录制','Open latest')}</button></div>
 <p id="recordStatus" role="status"></p><div id="recordFeedback" role="status" aria-live="polite" aria-atomic="true" hidden></div>
 <div class="record-playback"><h3>${L('回放','Playback')}</h3><p id="playbackName"></p><div class="record-controls"><button class="btn" id="replayPrev">◀</button><button class="btn" id="replayPlay">${L('播放','Play')}</button><button class="btn" id="replayNext">▶</button><label>${L('速度','Speed')}<select id="replaySpeed">${[.25,.5,1,2,5,10,20].map(v=>`<option ${rec.speed===v?'selected':''} value="${v}">${v}×</option>`).join('')}</select></label><button class="btn" id="replayView">${L('在 SCOPE 中分析','Analyze in SCOPE')}</button><button class="btn" id="replayLive">${L('返回实时','Return to live')}</button></div><input id="replaySeek" type="range" min="0" max="0" value="0" aria-label="${L('回放帧位置','Playback frame position')}"><p id="replayPosition"></p><canvas id="recordPreview" aria-label="${L('录制波形预览','Recording waveform preview')}"></canvas></div>
 <p class="hint">${L('上限:每条 10,000 帧 / 32 MiB。队列满会记录丢帧计数;采集错误会结束录制并保留已保存数据。关闭 app 会结束录制,不会继续后台采集。','Limits: 10,000 frames / 32 MiB per recording. Queue drops are counted. Acquisition errors end recording while retaining saved data. Closing the app finalizes recording; it does not continue acquisition.')}</p>`;
 $('filesWorkspace').innerHTML=`<div class="library-title"><h2>${L('本地文件库','Local file library')}</h2><button class="btn" id="filesRefresh">${L('刷新','Refresh')}</button><button class="btn" id="filesImport">${L('导入 .hdsrec','Import .hdsrec')}</button><input id="filesInput" type="file" accept=".hdsrec,application/json" hidden></div><p class="hint">${L('录制存放在项目 data/recordings.sqlite3。导入/导出使用独立 .hdsrec 文件。原厂 OWON .bin、CSV 波形导入和图片管理尚未实现;不会假装已兼容。','Recordings are stored in project data/recordings.sqlite3. Import/export uses portable .hdsrec files. Vendor OWON .bin, CSV waveform import and image management are not yet supported.')}</p><section id="libraryStorage" aria-label="Storage status"></section><div class="files-table-wrap"><table class="files-table"><thead><tr><th>${L('名称','Name')}</th><th>${L('来源','Source')}</th><th>${L('状态','State')}</th><th>${L('帧数 / 大小','Frames / size')}</th><th>${L('创建时间','Created')}</th><th>${L('操作','Actions')}</th></tr></thead><tbody id="filesRows"></tbody></table></div><div id="fileDropZone">${L('拖入 .hdsrec 文件以导入(≤48 MiB)','Drop a .hdsrec file to import (≤48 MiB)')}</div>`;
 $('recordName').oninput=e=>rec.name=e.target.value;
 $('recordInterval').onchange=e=>rec.interval=Number(e.target.value);
 $('recordStart').onclick=startRecording;$('recordStop').onclick=stopRecording;
 $('recordOpenLatest').onclick=async()=>{await refresh();const f=rec.files.find(f=>f.frames>0&&f.state!=='recording');if(f)openFile(f.id);else fail(Error(L('没有可回放的录制','No playable recording')));};
 $('filesRefresh').onclick=refresh;$('filesImport').onclick=()=>$('filesInput').click();$('filesInput').onchange=e=>{const file=e.target.files[0];e.target.value='';importFile(file);};
 const drop=$('fileDropZone');drop.ondragover=e=>{e.preventDefault();drop.classList.add('dragover');};drop.ondragleave=()=>drop.classList.remove('dragover');drop.ondrop=e=>{e.preventDefault();drop.classList.remove('dragover');if(e.dataTransfer.files.length!==1){fail(Error(L('请一次导入一个文件','Import one file at a time')));return;}importFile(e.dataTransfer.files[0]);};
 $('replayPrev').onclick=()=>seek(rec.index-1);$('replayNext').onclick=()=>seek(rec.index+1);
 $('replaySeek').oninput=e=>seek(Number(e.target.value));$('replayPlay').onclick=togglePlay;
 $('replaySpeed').onchange=e=>{rec.speed=Number(e.target.value);if(rec.playing){pause();togglePlay();}};
 $('replayView').onclick=()=>document.querySelector('#wsTabs [data-ws="scope"]').click();
 $('replayLive').onclick=goLive;$('backToLive').onclick=goLive;
 renderFiles();renderStatus();renderPlayback();
}
function renderStatus(){const s=rec.state;const status=$('recordStatus');if(!status)return;
 const starting=recordAction==='start',saving=recordAction==='stop'||s.flushing;
 $('recordStart').textContent=starting?L('正在开始...','Starting...'):s.active?L('● 录制中','Recording...'):L('开始录制','Start recording');
 $('recordStop').textContent=saving?L('正在保存...','Saving...'):L('停止并保存','Stop & save');
 $('recordStart').setAttribute('aria-busy',String(starting));$('recordStop').setAttribute('aria-busy',String(saving));
 status.classList.toggle('record-active',!!s.active&&!saving);status.classList.toggle('record-saving',!!saving);
 const feedback=$('recordFeedback');if(feedback){feedback.hidden=!recordFeedback;feedback.className=recordFeedback?'record-feedback '+recordFeedback.kind:'';
 if(recordFeedback){const f=recordFeedback;let text='';
 if(f.kind==='starting')text=L('正在开始录制，等待后端确认...','Starting recording; waiting for confirmation...');
 if(f.kind==='recording')text=L('● 录制已开始','Recording started')+' | '+f.name;
 if(f.kind==='saving')text=L('正在停止并写入文件，请勿关闭...','Stopping and saving; please keep the app open...');
 if(f.kind==='saved')text=L('✓ 已停止并保存','Saved successfully')+' | '+f.name+' | '+f.frames+L(' 帧',' frames')+' | '+(f.bytes/1048576).toFixed(2)+' MiB'+L(' | 可在 FILES 中查看',' | Available in FILES');
 if(f.kind==='error')text=L('未能确认操作成功: ','Operation not confirmed: ')+f.message;
 feedback.textContent=text;}}

 if(s.error&&recordFeedback?.kind==='recording'){recordFeedback={kind:'error',message:s.error};queueMicrotask(renderStatus);}
 status.textContent=(s.active?L('● 录制中','● Recording'):s.flushing?L('正在写盘...','Flushing...'):L('已停止','Stopped'))+' · '+s.frames+L(' 帧',' frames')+' · '+(s.bytes/1048576).toFixed(2)+' MiB · '+L('丢帧 ','Dropped ')+s.dropped+(s.error?' · '+s.error:'');
 $('recordStart').disabled=rec.busy||s.active||s.flushing||!rec.available;
 $('recordStop').disabled=rec.busy||!s.active&&!s.flushing;
 $('recordName').disabled=rec.busy||s.active||s.flushing;$('recordInterval').disabled=rec.busy||s.active||s.flushing;
}
function formatStorageBytes(n){if(!Number.isFinite(n)||n<0)return '—';const units=['B','KiB','MiB','GiB','TiB'];let i=0;while(n>=1024&&i<units.length-1){n/=1024;i++;}return n.toFixed(i?2:0)+' '+units[i];}
function renderStorage(){const el=$('libraryStorage');if(!el)return;const s=rec.storage;
 if(!s){el.className='storage-summary';el.textContent=L('存储状态暂不可用；若刚升级程序请重启后端。','Storage status unavailable; restart the backend if it was upgraded.');return;}
 const percent=s.disk_total_bytes>0?Math.min(100,Math.max(0,s.disk_used_bytes/s.disk_total_bytes*100)):0;
 el.className='storage-summary'+(s.low_disk_space?' storage-low':'');
 el.innerHTML=`<div class="storage-metrics"><div>${L('文件库占用','Library size')}<strong>${formatStorageBytes(s.library_bytes)}</strong><small>${L('包含数据库、WAL 与共享内存文件','Includes database, WAL and shared-memory files')}</small></div><div>${L('磁盘可用空间','Free on storage volume')}<strong>${formatStorageBytes(s.disk_free_bytes)}</strong><small>${L('磁盘所在卷剩余空间，非软件配额','Shared volume space, not an app quota')}</small></div><div>${L('全部录制','All recordings')}<strong>${s.recording_count} / ${s.frame_count} ${L('帧','frames')}</strong><small>${L('帧数据净荷','Frame payload')}: ${formatStorageBytes(s.payload_bytes)}</small></div></div>
 <label>${L('卷已用空间（含其他文件）','Volume used (includes other files)')}: ${formatStorageBytes(s.disk_used_bytes)} / ${formatStorageBytes(s.disk_total_bytes)} (${percent.toFixed(1)}%)<progress max="100" value="${percent}"></progress></label>
 <p>${L('单条上限','Per recording')}: ${s.limits.recording_frames.toLocaleString()} ${L('帧或','frames or')} ${formatStorageBytes(s.limits.recording_bytes)}; ${L('导入上限','Import limit')}: ${formatStorageBytes(s.limits.import_bytes)}.</p>
 <p>${L('删除录制后数据库文件可能不会立即缩小；空闲页会被自动复用。','Deleting recordings may not shrink the database immediately; free pages are reused.')} ${L('可复用空闲页','Reusable pages')}: ${formatStorageBytes(s.reusable_database_bytes)}.</p>
 ${s.recording_count>s.limits.list_entries?`<p>${L('列表仅显示最新','List shows the latest')} ${s.limits.list_entries} ${L('条；上方总计包含全部录制。','entries; totals above include all recordings.')}</p>`:''}
 ${s.low_disk_space?`<p class="storage-warning">${L('磁盘可用空间偏低，长时间录制前请确认剩余容量。','Low disk space: check capacity before long recordings.')}</p>`:''}
 <small>${escape(s.directory)}</small>`;
}
function renderFiles(){renderStorage();const table=$('filesRows');if(!table)return;table.innerHTML='';
 for(const f of rec.files){const row=document.createElement('tr');for(const text of [f.name,f.source,f.state,`${f.frames} / ${(f.bytes/1048576).toFixed(2)} MiB`,new Date(f.created*1000).toLocaleString(HDSI18n.language==='en'?'en-GB':'zh-CN')]){const td=document.createElement('td');td.textContent=text;row.appendChild(td);}
 const td=document.createElement('td');td.className='file-actions';
 for(const [title,fn,disabled] of [[L('打开','Open'),()=>openFile(f.id),!f.frames||f.state==='recording'],[L('下载','Download'),()=>exportFile(f.id),f.state==='recording'],[L('改名','Rename'),()=>renameFile(f),false],[L('删除','Delete'),()=>deleteFile(f),f.state==='recording']]){const b=document.createElement('button');b.className='btn sm';b.textContent=title;b.disabled=disabled;b.onclick=fn;td.appendChild(b);}row.appendChild(td);table.appendChild(row);}
 if(!rec.files.length){const row=document.createElement('tr'),td=document.createElement('td');td.colSpan=6;td.textContent=L('文件库为空,先录制或导入 .hdsrec。','No recordings. Start recording or import .hdsrec.');row.appendChild(td);table.appendChild(row);}
}
function renderPlayback(){if(!$('replaySeek'))return;const f=rec.selected,n=f?.frames||0;
 $('playbackName').textContent=selectedLabel();$('replaySeek').max=Math.max(0,n-1);$('replaySeek').value=rec.index;$('replaySeek').disabled=!n;
 $('replayPosition').textContent=n?`${rec.index+1} / ${n} · ${(f.times[rec.index]||0).toFixed(3)} s · ${f.source}`:L('在 FILES 中打开录制,或点击“打开最近录制”。','Open a recording in FILES, or use Open latest.');
 $('replayPlay').textContent=rec.playing?L('暂停','Pause'):L('播放','Play');
 for(const id of ['replayPrev','replayNext','replayPlay','replayView'])$(id).disabled=!n;
 banner.hidden=!replayActive;banner.querySelector('span').textContent=L('回放 · ','PLAYBACK · ')+selectedLabel();$('backToLive').textContent=L('返回实时','Return to live');
 dispatchEvent(new CustomEvent('hds-record-state',{detail:{selected:rec.selected,index:rec.index,active:replayActive}}));
 drawPreview();
}
function drawPreview(){const c=$('recordPreview');if(!c)return;const r=c.getBoundingClientRect();if(r.width<1||r.height<1)return;const d=devicePixelRatio||1;c.width=Math.round(r.width*d);c.height=Math.round(r.height*d);const ctx=c.getContext('2d');ctx.setTransform(d,0,0,d,0,0);ctx.fillStyle=TH.plot;ctx.fillRect(0,0,r.width,r.height);
 if(!frame||!replayActive)return;ctx.strokeStyle=TH.grid;ctx.lineWidth=1;for(let i=1;i<8;i++){ctx.beginPath();ctx.moveTo(0,i*r.height/8);ctx.lineTo(r.width,i*r.height/8);ctx.stroke();}
 frame.data.forEach((a,j)=>{const channel=frame.head.channels.find(c=>c.name===frame.names[j]);if(!channel)return;ctx.strokeStyle=st.ch[channel.index-1].color;ctx.beginPath();for(let i=0;i<a.length;i++){const x=i/(a.length-1)*r.width,y=r.height/2-(a[i]/channel.vdiv+channel.offset_div)*r.height/8;i?ctx.lineTo(x,y):ctx.moveTo(x,y);}ctx.stroke();});
}
async function refresh(){const revision=recordRevision;try{const result=await jsonApi('/api/library');if(revision!==recordRevision)return;rec.storage=result.storage||null;rec.files=result.files;if(!rec.busy)rec.state=result.recorder;rec.available=result.available;renderFiles();renderStatus();}catch(e){if(revision===recordRevision){rec.storage=null;renderStorage();fail(e);}}}
async function startRecording(){if(rec.busy||rec.state.active||rec.state.flushing)return;clearError();rec.busy=true;recordAction='start';recordRevision++;recordFeedback={kind:'starting'};renderStatus();
 const name=rec.name.trim()||'Recording '+new Date().toISOString();
 try{const state=await jsonApi('/api/record/start','POST',{name,interval:rec.interval});rec.state=state;if(!state.active||!state.id||state.error)throw Error(state.error||'Recording start was not confirmed');recordFeedback={kind:'recording',name};}
 catch(e){recordFeedback={kind:'error',message:e.message};fail(e);}
 finally{rec.busy=false;recordAction='';recordRevision++;renderStatus();await refresh();}}
async function stopRecording(){if(rec.busy||!rec.state.active&&!rec.state.flushing)return;clearError();rec.busy=true;recordAction='stop';recordRevision++;recordFeedback={kind:'saving'};renderStatus();
 try{const state=await jsonApi('/api/record/stop','POST',{});rec.state=state;if(state.active||state.flushing||state.error||!state.id)throw Error(state.error||'Recording has not finished saving');
 const info=await jsonApi('/api/library/'+encodeURIComponent(state.id));if(info.state!=='complete'||info.frames!==state.frames)throw Error(info.error||'Saved recording metadata could not be verified');
 recordFeedback={kind:'saved',name:info.name,frames:info.frames,bytes:info.bytes};}
 catch(e){recordFeedback={kind:'error',message:e.message};fail(e);}
 finally{rec.busy=false;recordAction='';recordRevision++;renderStatus();await refresh();}}
const CACHE_MAX=128;const frameCache=new Map();let cacheRid=null;let playAnchorWall=0,playAnchorTime=0;
function clearFrameCache(rid=null){if(rid!==null&&rid!==cacheRid)return;frameCache.clear();if(rid===null)cacheRid=null;}
function putCachedFrame(rid,seq,buf){if(cacheRid!==rid){frameCache.clear();cacheRid=rid;}if(frameCache.has(seq))frameCache.delete(seq);frameCache.set(seq,buf);while(frameCache.size>CACHE_MAX){frameCache.delete(frameCache.keys().next().value);}}
function getCachedFrame(rid,seq){if(cacheRid!==rid||!frameCache.has(seq))return null;const buf=frameCache.get(seq);frameCache.delete(seq);frameCache.set(seq,buf);return buf;}
async function fetchFrame(rid,index){
 const hit=getCachedFrame(rid,index);if(hit)return hit;
 const batchStart=Math.max(0,index-(index%32));
 try{
  const response=await api('/api/library/'+encodeURIComponent(rid)+'/frames?start='+batchStart+'&count=32');
  const buf=await response.arrayBuffer();const dv=new DataView(buf);
  if(buf.byteLength>=4){const count=dv.getUint32(0,true);let off=4;
   for(let i=0;i<count&&off+8<=buf.byteLength;i++){const seq=dv.getUint32(off,true),len=dv.getUint32(off+4,true);off+=8;if(off+len>buf.byteLength)break;putCachedFrame(rid,seq,buf.slice(off,off+len));off+=len;}
  }
  const loaded=getCachedFrame(rid,index);if(loaded)return loaded;
 }catch{}
 const response=await api('/api/library/'+encodeURIComponent(rid)+'/frames/'+index);const block=await response.arrayBuffer();putCachedFrame(rid,index,block);return block;
}
function resetPlayClock(){if(!rec.selected||!rec.selected.times?.length)return;playAnchorWall=performance.now();playAnchorTime=rec.selected.times[rec.index]||0;}
function pause(){rec.playing=false;clearTimeout(rec.timer);rec.generation++;renderPlayback();}
async function openFile(id){pause();clearError();if(cacheRid!==id)clearFrameCache();try{rec.selected=await jsonApi('/api/library/'+encodeURIComponent(id));if(!rec.selected.frames)throw Error('Empty recording');document.querySelector('#wsTabs [data-ws="rec"]').click();await seek(0);}catch(e){fail(e);}}
async function seek(index,keepPlaying=false){if(!rec.selected)return;if(!keepPlaying)pause();const n=++rec.generation;index=Math.min(rec.selected.frames-1,Math.max(0,index));try{const block=await fetchFrame(rec.selected.id,index);if(n!==rec.generation)return;rec.index=index;showRecordedPacket(block);frame.recordingDevice=rec.selected.device;frame.recordingSource=rec.selected.source;frame.recordingTime=rec.selected.created;renderPlayback();}catch(e){pause();fail(e);}}
function togglePlay(){if(rec.playing){pause();return;}if(!rec.selected||!rec.selected.frames)return;rec.playing=true;if(rec.index>=rec.selected.frames-1)rec.index=0;resetPlayClock();renderPlayback();playTick(rec.index);}
async function playTick(index=rec.index){if(!rec.playing)return;const generation=rec.generation;await seek(index,true);if(!rec.playing||generation!==rec.generation)return;const times=rec.selected?.times||[],lastIdx=(rec.selected?.frames||1)-1;if(rec.index>=lastIdx){pause();return;}const elapsedRec=(performance.now()-playAnchorWall)/1000*rec.speed+playAnchorTime;let nextIdx=rec.index+1;const curTime=times[rec.index]||0;while(nextIdx<lastIdx&&(times[nextIdx]||0)>curTime&&(times[nextIdx]||0)<=elapsedRec)nextIdx++;const targetDt=Math.max(0,(times[nextIdx]||0)-elapsedRec);const waitMs=Math.max(16,Math.min(5000,targetDt*1000/rec.speed));rec.timer=setTimeout(()=>playTick(nextIdx),waitMs);}
function goLive(){pause();rec.generation++;returnToLive();renderPlayback();}
async function exportFile(id){try{const response=await api('/api/library/'+id+'/export');download('hds_recording_'+id+'.hdsrec',await response.blob());}catch(e){fail(e);}}
async function renameFile(f){const name=prompt(L('录制名称','Recording name'),f.name);if(name===null)return;try{await jsonApi('/api/library/'+f.id,'PATCH',{name});if(rec.selected?.id===f.id){rec.selected.name=name;renderPlayback();}await refresh();}catch(e){fail(e);}}
async function deleteFile(f){if(!confirm(L('永久删除这条录制?\n','Permanently delete this recording?\n')+f.name))return;try{await jsonApi('/api/library/'+f.id,'DELETE');clearFrameCache(f.id);if(rec.selected?.id===f.id){goLive();rec.selected=null;renderPlayback();}await refresh();}catch(e){fail(e);}}
async function importFile(file){if(!file)return;clearError();if(file.size>48*1024*1024||!file.name.toLowerCase().endsWith('.hdsrec')){fail(Error(L('请选择 ≤48 MiB 的 .hdsrec 文件','Choose a .hdsrec file of at most 48 MiB')));return;}try{const response=await api('/api/library/import',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});const result=await response.json();await refresh();await openFile(result.id);}catch(e){fail(e);}}
setInterval(()=>{if(rec.state.active||rec.state.flushing||$('ws-rec').classList.contains('active')||$('ws-files').classList.contains('active'))refresh();},1500);
addEventListener('hds-language-change',()=>{render();});addEventListener('resize',()=>setTimeout(drawPreview,150));
$('wsTabs').addEventListener('click',()=>{if($('ws-rec').classList.contains('active')||$('ws-files').classList.contains('active')){refresh();setTimeout(drawPreview,50);}});
// Protect playback while leaving cursors, measurements, export and reference creation available.
const originalSet=setPlaybackMode;setPlaybackMode=function(active){originalSet(active);banner.hidden=!active;$('btnAuto').disabled=active||displayFrozen||!st.pcAutoSafe;setRunBtn();};
window.HDSRecords={seek,live:goLive,
 async openLatest(){await refresh();const f=rec.files.find(f=>f.frames>0&&f.state!=='recording');if(!f)throw Error(L('没有可回放的录制','No playable recording'));await openFile(f.id);},
 state:()=>({selected:rec.selected,index:rec.index,active:replayActive})};
render();refresh();
})();
