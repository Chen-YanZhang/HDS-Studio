/* Presentation-only localization. Protocol commands, option values and state keys are never translated. */
(() => {
'use strict';
const dictionary = {
'PC APP \u53cd\u76f8':'PC APP inversion',
'发送 :RUNning RUN/STOP;按钮颜色以仪器回读为准':'Sends :RUNning RUN/STOP; colour follows device readback',
'单次采集尚未验证':'Single-shot not verified',
'远程启停 / 单次采集尚未验证;仍显示仪器实际状态':'Remote run/stop and single-shot are not verified; the actual device status is still shown',
'尚未完成真机验证':'Not verified on the physical device',
'X+Y跟踪':'X+Y Track',
'吸附':'Snap',
'直流电压':'DC voltage','交流电压':'AC voltage','直流电流':'DC current','交流电流':'AC current','电阻':'Resistance',
'量程/REL 回读尚未实现 / Range and REL readback not implemented':'Range and REL readback not implemented',
'模式未确认,请检查机身模式或后端版本':'Mode not confirmed: check instrument mode or backend version',
'读数缺少有效单位或单位不匹配;不计入统计':'Reading has no valid matching unit; excluded from statistics',
'未回读硬件量程,量程条停用':'Hardware range unavailable; range bar disabled',
'正在切换并回读确认...':'Switching and verifying mode...',
'R1–R4 已满,请先删除一条;不会自动覆盖参考。':'R1–R4 are full. Delete a reference first; existing references will not be overwritten.',
'后端未连接':'Backend not connected','后端断开,重连中...':'Backend disconnected; reconnecting...','正在连接后端...':'Connecting to backend...',
'采集已停止 — 设备断开?重启后端':'Acquisition stopped. Check the device and restart the backend.',
'已连接后端':'Backend connected','模拟器 SIMULATED':'SIMULATED','模拟器运行中 (SIM)':'Simulated (SIM)','离线文件库':'Offline library','设备未连接':'Device disconnected','模拟已停止':'Simulator stopped','未连接':'Disconnected','等待第一帧...':'Waiting for the first frame...','采集已停止':'Acquisition stopped','未连接后端':'Backend disconnected',
'打开光标并等待数据':'Enable cursors and wait for data','测量 / 源':'Measurement / source',
'选中后拖动曲线或滚轮调整刻度':'Select, then drag the trace or scroll to change its scale',
'独立刻度与偏移':'Independent scale and offset','显示/隐藏':'Show / hide','清除全部参考':'Clear all references',
'滚轮向上:减小 V/div(放大波形);向下:增大 V/div':'Scroll up: smaller V/div (zoom in); down: larger V/div',
'滚轮上下移动波形:每次 0.20 div;Shift+滚轮微调 0.04 div':'Scroll to shift vertically: 0.20 div; Shift+scroll: 0.04 div',
'已选 · 滚轮':'Selected · scroll','通道开/关':'Channel on / off','设备测频':'Device frequency',
'设为触发源':'Use as source','非当前触发源。斜率/电平先记在 PC 端,点"设为触发源"时自动下发。':'Inactive source. Slope and level are stored on the PC until you select this source.',
'每个通道:垂直 / 触发 上下排列':'Per channel: vertical / trigger stacked',
'每行一个通道:左 垂直 · 右 触发':'Per row: vertical left · trigger right',
'右栏布局:自动 → 单列 → 两列':'Sidebar layout: auto → one column → two columns',
'滚轮调整 Time/div;也可 Shift+滚轮在波形区调整':'Scroll to change Time/div; Shift+scroll over the plot also works',
'左右拖动或滚轮调水平位置;双击归零':'Drag horizontally or scroll to shift time position; double-click to reset',
'水平位置:左右拖动或滚轮调整,双击归零':'Time position: drag horizontally or scroll; double-click to reset',
'波形区:滚轮=V/div,Shift+滚轮=Time/div,拖动=偏移,拖右缘 T=触发电平,悬停=读数;光标线可拖,Alt+拖动联动':'Plot: scroll = V/div; Shift+scroll = Time/div; drag = offset; right T = trigger level; hover = readout. Drag cursor lines; Alt+drag links them.',
'点击移除':'Click to remove','统计 min/max/avg':'Stats min/max/avg',
'PC 端对每帧原始采样计算(Rise/Fall = 10–90%,宽度取中点交越均值);最多 10 项,选择会记住。':'Computed on the PC from samples (rise/fall: 10–90%; widths: mean midpoint crossings). Up to 10 measurements; selection is saved.',
'X+Y:同编号配成十字,拖任一线/交点二维平移;不自动吸附波形':'X+Y: matching numbers form pairs. Drag either line or the intersection in 2D; no automatic waveform snapping.',
'X+Y:全部十字成组平移;其他模式:同轴联动。Alt+拖动同效':'X+Y: move all pairs together. Other modes: link cursors on the same axis. Alt+drag does the same.',
'数学通道在 PC 端对两路原始采样逐点计算,以 ':'Computed point by point from both channels on the PC; shown in ',
' 显示,左缘 M 标为其零电平。CH1×CH2 的单位为 V2(功率需再除以负载电阻)。':'. The left M marker indicates zero. CH1×CH2 has units of V2; it is not automatically a power measurement.',
'R1–R4 为冻结的虚拟通道,不是额外硬件输入。刻度/偏移独立;MEASURE 使用捕获时的数据和采样间隔。刷新页面会清空。':'R1–R4 are frozen virtual channels, not extra hardware inputs. Scale and offset are independent. Measurements use captured samples and timing. Reloading clears references.',
'选 CH1/CH2 后按 R 冻结。上方常驻参考栏可直接删除。':'Select CH1/CH2 and press R to freeze. Delete references from the persistent reference bar above.',
'。CSV 列:time_iso, unix_s, source, item, value。记录由前端定时器驱动,页面须保持打开(可最小化到后台,但浏览器会把定时器降到 ≥1 s)。':'. CSV columns: time_iso, unix_s, source, item, value. Browser-timed logging requires the page to stay open; background throttling can increase the interval to 1 s or more.',
'(空回复 / 超时)':'(empty reply / timeout)',
'请重启后端以启用新版 AUTO':'Restart the backend to enable the updated AUTO function',
'AUTO 已完成,但需注意:':'AUTO completed with warnings:', 'AUTO 调整失败: ':'AUTO failed: ',
'尚无波形数据,请连接设备或模拟器后再截屏。':'No waveform data yet. Connect a device or simulator before capturing.',
'截屏失败: ':'Screenshot failed: ','调整中...':'Adjusting...',
'当前白天模式 — 点击切换到夜晚(黑白灰)':'Day theme — switch to Night (grayscale)',
'当前夜晚模式 — 点击切换到白天':'Night theme — switch to Day',
'按窗口大小重新适配;启动时默认自动':'Fit to the window; automatic on startup',
'放大(手动模式可能需要滚动)':'Enlarge UI (manual zoom may require scrolling)',
':点击选中,上下拖动;重叠时 Alt+点击轮选':': click to select; drag vertically; Alt+click cycles overlapping traces',
'当前 PC 波形画面导出 JPG(不是仪器 LCD 截图)':'Export the PC waveform as JPG (not the instrument LCD)',
'PC 端波形区导出 PNG':'Export the PC waveform as PNG','当前帧全部采样导出 CSV':'Export current-frame samples as CSV',
'示波器使用指南 (F1)':'Oscilloscope guide (F1)','白天 / 夜晚':'Day / Night','界面缩小':'Smaller UI','界面放大':'Larger UI','自适应窗口大小':'Fit UI to window',
'切到此页即开始轮询':'Polling starts when this page is active','统计(本次会话)':'Session statistics',
'读数由后端 ':'Readings are polled by the backend using ',
' 轮询;功能/量程按钮直接下发 SCPI。要记录到 CSV,用 LOGGER 面板选 DMM 作为源。':'. Function and range buttons send SCPI commands. For CSV logging, select DMM in LOGGER.',
'RECORD — 波形录像 / 回放':'RECORD — Waveform recording / playback','FILES — 文件管理':'FILES — File manager',
'规划中(含旧版 OWON .bin SPBXDS 读取)。':'Planned (including legacy OWON .bin / SPBXDS import).','规划中。':'Planned.',
'# SCPI 控制台 — 以 ? 结尾的命令显示返回;其余只发送。↑↓ 历史':'# SCPI console — commands ending in ? show a reply; others are sent without a reply. ↑↓ history',
'量程条满刻度':'Bar full scale','趋势(最近 ':'Trend (last ',' 样本)':' samples)',
' 点 · ':' points · ','分辨率':'Resolution','0 dBV 顶 / −80 dBV 底':'0 dBV top / −80 dBV bottom','峰值':'Peak',
'触发耦合':'Trig. coupling','边沿触发':'Edge trigger','触发源':'Trigger source','触发':'Trigger',
'读数框位置':'Readout position','读数框':'Readout','光标模式':'Cursor mode','光标源':'Cursor source',
'X 时间光标':'X time cursors','X 时间':'X time','Y 电压':'Y voltage','X · 时间':'X · time',
'冻结参考':'Frozen reference','冻结 CH1':'Freeze CH1','冻结 CH2':'Freeze CH2','冻结':'Frozen',
'下一量程':'Next range','AUTO 量程':'Auto range','清零统计':'Reset stats','清零':'Reset','归零':'Zero',
'停止记录':'Stop logging','开始记录':'Start logging','下载 CSV':'Download CSV','记录中':'Logging','条记录':'records','最近':'Last',
'通断':'Continuity','二极管':'Diode','电容':'Capacitance','截屏':'Screenshot','帮助':'Help',
'快捷键':'Shortcuts','存储深度':'Memory','垂直':'Vertical','偏移':'Offset','耦合':'Coupling','探头':'Probe','反相':'Invert',
'斜率':'Slope','电平':'Level','位置':'Position','平均':'Average','状态':'Status','线型':'Style','矢量':'Lines','余辉':'Persistence',
'单列':'One column','两列':'Two columns','见 CURSORS 面板':'See CURSORS','选通道':'Select channel','选中':'Selected',
'光标':'Cursors','运算':'Operation','品红':'magenta','隐藏':'Hidden','删除':'Delete','添加:':'Add:',
'联动':'Link','均布':'Spread','比较':'Compare','跟踪':'Track','模式':'Mode','项目':'Item','间隔':'Interval',
'样本':'Samples','白天':'Day','夜晚':'Night','自动':'Auto','缩小':'Zoom out','发送':'Send','清屏':'Clear console','清除':'Clear',
'系统':'System','水平/采集':'Horizontal / acquisition','通道':'Channel','测量':'Measure','时间':'Time','轴':'axis','源':'Source','点':'Dots','关':'Off',
'次/s':'reads/s','超时 ':'Timeout ',
'把 ':'Set ',' 设为触发源,并下发此处记忆的斜率/电平':' as trigger source and apply its stored slope and level',
'电平设到 ':'Set level to the midpoint of ',' 当前波形的中点':' current waveform'
};
const keys=Object.keys(dictionary).sort((a,b)=>b.length-a.length);
const pattern=new RegExp(keys.map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'g');
let lang=localStorage.getItem('hds-language')==='en'?'en':'zh';
const originals=new WeakMap(),attributeOriginals=new WeakMap();
const hasCJK=s=>/[\u3400-\u9fff]/.test(s);
function t(text){return lang==='en'?String(text).replace(pattern,m=>dictionary[m]):String(text);}
function skip(node){return node.parentElement?.closest('script,style,#scopeHelp,#btnLanguage,code,#scpiIn,.term .tx,.term .rx,.cmdlist div');}
function translateText(node){if(skip(node))return;const current=node.nodeValue;let info=originals.get(node);
 if(!info||current!==info.output){info={source:current,output:current};originals.set(node,info);}
 const result=t(info.source);if(result!==current)node.nodeValue=result;info.output=result;
}
function translateAttrs(el){if(el.closest('script,style,#scopeHelp,#btnLanguage'))return;
 let entries=attributeOriginals.get(el);if(!entries){entries={};attributeOriginals.set(el,entries);}
 for(const attr of ['title','aria-label','placeholder']){if(!el.hasAttribute(attr))continue;const current=el.getAttribute(attr);let info=entries[attr];if(!info||current!==info.output)info=entries[attr]={source:current,output:current};const value=t(info.source);if(value!==current)el.setAttribute(attr,value);info.output=value;}
}
function subtree(node){if(node.nodeType===Node.TEXT_NODE){translateText(node);return;}if(node.nodeType!==Node.ELEMENT_NODE)return;
 if(node.matches('script,style,#scopeHelp,#btnLanguage'))return;
 translateAttrs(node);const walker=document.createTreeWalker(node,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);let child;
 while(child=walker.nextNode()){if(child.nodeType===Node.TEXT_NODE)translateText(child);else translateAttrs(child);}
}
const observer=new MutationObserver(records=>{observer.disconnect();for(const r of records){if(r.type==='childList')r.addedNodes.forEach(subtree);else if(r.type==='characterData')translateText(r.target);else translateAttrs(r.target);}watch();});
function watch(){observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['title','aria-label','placeholder']});}
function apply(){observer.disconnect();document.documentElement.lang=lang==='en'?'en':'zh-CN';subtree(document.body);const b=document.getElementById('btnLanguage');if(b){b.textContent='中/EN';b.title=lang==='en'?'Switch to Chinese':'切换到英语';b.setAttribute('aria-label',lang==='en'?'Switch to Chinese':'切换到英语');b.setAttribute('aria-pressed',String(lang==='en'));}watch();}
function set(next){lang=next==='en'?'en':'zh';localStorage.setItem('hds-language',lang);apply();dispatchEvent(new CustomEvent('hds-language-change',{detail:lang}));}
window.HDSI18n={t,get language(){return lang;},apply,set,hasCJK};
window.drawText=(ctx,text,...args)=>ctx.fillText(t(text),...args);
const originalAlert=window.alert.bind(window);window.alert=message=>originalAlert(t(message));
document.getElementById('btnLanguage').addEventListener('click',()=>set(lang==='en'?'zh':'en'));
apply();
})();
