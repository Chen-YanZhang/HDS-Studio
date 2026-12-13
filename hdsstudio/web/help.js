/* Local, read-only oscilloscope guide. Opening help never sends a device command. */
(() => {
const topics=[
['start','从这里开始:第一次看波形',`<p>示波器显示的是<strong>电压随时间怎样变化</strong>:横轴是时间,纵轴是电压。它不仅告诉你“多少伏”,还能看到脉冲、噪声、毛刺、上升沿和信号之间的时间关系。</p>
<ol><li><strong>先确认测量安全</strong>,再接探头。初学优先用已知、安全的低压信号;不要拿市电作为练习。</li><li>探头拨到适合的倍率(常用 10X),软件 CH1 的“探头”也选 10X。接地端接电路的安全参考地,探针接信号点。</li><li>选 CH1,耦合先用 DC;把 V/div 调到波形上下都在屏幕内。</li><li>调 Time/div,让屏幕显示约 2–5 个周期。</li><li>触发源选 CH1,斜率选上升,触发电平放在波形高低电平之间,模式先用 Auto。</li><li>波形稳定后,用 MEASURE 看频率、Vpp,用 CURSORS 量时间差;需要比较变化前后时按 R 冻结参考。</li></ol>
<p class="example">练习:1 kHz、0–3.3 V 方波,可从 1 V/div、200 μs/div、上升沿触发、电平约 1.65 V 开始。这是设置示例,不是对未知电路的推荐量程。</p>
<p>启动 start-sim.cmd 时数据来自模拟器,不是仪器。它适合练习界面操作,不能用来证明 HDS242 的硬件功能已验证。</p>`],
['safety','接线安全与探头',`<div class="warning"><strong>不要假定手持示波器、两个通道或 USB 接口彼此隔离。</strong>接上电脑或充电器后,接地关系可能改变。按仪器和探头手册核对输入上限、共模电压、CAT 等级及隔离说明。</div>
<ul><li>普通探头的地夹不是“任意负极”。把地夹接到市电火线或非地参考的高压节点,可能短路、损坏设备或触电。</li><li>测市电、逆变器、开关电源一次侧或高边信号,应由具备相应资质的人使用适当额定的差分/隔离测量设备。不要断开保护接地来“浮地”测量。</li><li>软件选择 10X 不会改变探头实体开关,也不会提高仪器实际耐压。</li><li>10X 通常负载电容更小,但也会衰减信号。依据探头规格选择倍率;用仪器规定的校准输出进行探头补偿,方波顶端应平整。</li><li>测低压高速信号时,过长地线可能引入振铃;在安全接地前提下采用合适的短接地连接。</li></ul>`],
['vertical','垂直:V/div、偏移、耦合、倍率',`<dl><dt>V/div</dt><dd>每个竖格代表多少伏。500 mV/div 时跨 4 格约为 2 V。值越小,看得越放大;不要让波形越出量程。</dd><dt>偏移</dt><dd>上下移动显示位置,方便比较多个波形。移动图形不等于改变电路电压;当前软件向仪器发送的偏移单位仍需真机核验。</dd><dt>DC / AC / GND</dt><dd>DC 同时显示直流和交流分量;AC 去除直流分量,但会衰减/改变低频信号,不能用它测直流电平。GND 用来查看零电平基线,不是安全断开探头的替代品。</dd><dt>探头 1X / 10X / 100X / 1000X</dt><dd>必须匹配真实探头倍率,否则读数可能相差 10 倍或更多。HEAD 的倍率换算语义尚需 HDS242 实测确认。</dd><dt>反相</dt><dd>用于反向显示波形。当前反相在设备、解码和绘图层之间的语义尚未完整校验,不应用它作为极性测量的唯一依据。</dd></dl>
<p>直接点击曲线或左侧箭头标签选中,按住曲线上下拖动;滚轮调选中曲线的 V/div。也可直接悬停在 CH1/CH2 的 V/div 框滚轮调档,无需先选通道;向上减小 V/div,向下增大。偏移框滚轮向上/下移动波形,每次 0.20 格;Shift+滚轮微调 0.04 格。偏移按当前 25 码/格假设换算,待真机确认。空白处不会拖动通道。曲线重叠时 Alt+点击轮选。</p>`],
['time','水平:时间、采样率与存储深度',`<dl><dt>Time/div</dt><dd>每个横格代表的时间。当前 HDS 布局是 12 横格,200 μs/div 对应约 2.4 ms 的屏幕时间范围。</dd><dt>周期与频率</dt><dd>相邻同类边沿的时间间隔为周期 T,频率 f = 1/T。例如 T = 1 ms,f = 1 kHz。</dd><dt>采样率与点数</dt><dd>125 kS/s 表示每秒采样 125,000 次,采样间隔为 8 μs;300 点是当前传到 PC 的记录点数,不是仪器全部存储能力。仪器 ADC 采样率与传出的屏幕波形有效点间隔可能不同,不能一概等同。</dd><dt>4K / 8K</dt><dd>设置设备存储深度,并不等于当前 PC 显示了全部深存储。深存储下载/缩放尚未完整实现。</dd></dl>
<div class="warning">点太少会漏掉窄脉冲或产生混叠,看到的低频形状可能不是真实信号。插值得到更多小数,不代表测量分辨率更高。高速边沿需要足够采样率、模拟带宽和合适探头。</div>
<p>先缩小时基看清边沿,再适当拉长时基观察周期或偶发事件。Time/div 数值上滚轮或波形区 Shift+滚轮、←/→ 调时基。顶部橙色三角标和 HORIZONTAL 的位置数值可左右拖动;悬停滚轮每次移动 1 div,双击归零。拖动松手时才向设备提交偏移;设备返回新数据前不会伪造移动后的采样。此整数格步长来自当前协议实现,仍待真机验证。</p>`],
['trigger','触发:让波形稳定,抓住一次事件',`<p>触发规定“什么事件出现时,以它为时间参考开始显示”。无合适触发,重复波形会左右漂移。</p>
<ol><li><strong>源</strong>:选你要观察的通道 CH1 或 CH2。</li><li><strong>斜率</strong>:RISE 是电压向上跨过电平,FALL 是向下跨过。</li><li><strong>电平</strong>:放在波形最小值与最大值之间。50% 按钮取当前收到的波形最大/最小值中点;噪声和异常尖峰会影响这个中点。</li><li><strong>模式</strong>:Auto 在没有满足触发时仍可显示;Normal 等待条件满足,适合过滤无关事件;Single 用来等待一次事件并停止。顶部 SINGLE 按钮和 S 快捷键已移除。触发区 Single 模式选项保留，远程重新武装仍未验证。</li></ol>
<p class="example">抓一次低压按钮脉冲:先确认幅度和时基,选该通道的上升沿,电平设在低/高电平之间,选择 Single,再产生脉冲。实际停止行为以仪器状态为准。</p>
<p><strong>HDS242 只有一套当前触发源。</strong>两张触发卡不是双通道同时独立触发。非活动卡只在 PC 暂存电平/斜率;点“设为触发源”才下发。触发耦合与通道输入耦合是不同设置。</p>
<p>RUN/STOP 控制采集运行状态,不是断开探头。AUTO 现在只发送一次原生 :AUTOset ON 命令。示波器自己选择参数，PC 短暂等待回读稳定后显示结果，不再逐项改写量程和偏移，也不会强制两通道分层。回读稳定不等于仪器提供了明确的完成应答。失败时显示错误，不自动重发或恢复旧设置。这与界面自动缩放不同。</p>`],
['measure','MEASURE:自动测量怎么读',`<dl><dt>Vpp / Vmax / Vmin</dt><dd>峰峰值=最大值−最小值;最大/最小值容易受毛刺和噪声影响。</dd><dt>Vavg / Vrms</dt><dd>平均电压/均方根电压。当前 Vrms 包含直流分量,不是单独的 AC RMS;统计的是当前记录范围,不保证包含整数个周期。</dd><dt>Freq / Period</dt><dd>频率/周期,当前 PC 算法依赖中点交越。噪声、多重交越或记录内周期不足时可能不可靠。</dd><dt>Duty+、+Width、−Width</dt><dd>高电平占空比、高电平持续时间、低电平持续时间。当前按波形中点交越计算,复杂波形需人工检查。</dd><dt>Rise / Fall</dt><dd>10%→90% 上升时间、90%→10% 下降时间。当前采用记录极值推算阈值并寻找完整边沿;采样不足、振铃或噪声会影响结果。</dd></dl>
<p>点“+ 项目”添加测量列,点列标题移除,最多 10 项;CH1、CH2、R1–R4 各有自己的行。显示 — 表示缺数据或无法算出,不是零。</p>
<p>“统计 min/max/avg”累计最多 100 个新处理的接收帧。同一帧重复绘制、STOP 状态和回放不会新增统计样本;但这不等于仪器提供了 100 个独立采集事件,不能用于正式不确定度评定。</p>`],
['cursors','CURSORS:X1–X4 / Y1–Y4',`<ol><li>进入 CURSORS,选 X 时间、X+Y 或跟踪模式。</li><li>“光标源”选择 CH1、CH2、MATH 或已有的 R 参考。</li><li>左侧 X 轴/Y 轴各自点 + 增加到四条,编号按钮的 × 删除;每轴至少保留一条。X 与 Y 独立选择 A/B 比较对。顶部模式决定显示 X、Y 或 X+Y。</li><li>X 光标为贯穿波形区的竖向实线,顶部色块标注 X1–X4;拖动线的任意位置或编号左右移动。Y 光标为横向实线,编号在右端。悬停 X 线滚轮每次微调一个当前记录采样间隔,Y 线滚轮每次微调 0.04 格;“均匀分布”重置位置。</li><li>比较 A/B 任选两点,例如 A=X2、B=X4。表格同时显示各点时间、各通道电压及 B−A 差值。</li></ol>
<p><strong>1/|Δt| 只有当两点相隔一个周期时才表示信号频率。</strong>若相隔三个周期,应使用 3/|Δt|,不能直接把光标频率读数当作真实频率。</p>
<p>“全部联动”或 Alt+拖动让所有 X 光标保持间距一起移动。Y 电压模式支持最多四条水平电压线,按选定源的刻度换算;X+Y 中 X1/Y1、X2/Y2 等同编号自动配对。拖动竖线、横线、编号或 XY 交点都能二维平移整组;从线的远端抓取不会使交点跳到鼠标处。普通 X+Y 保留自由二维定位,不吸附波形。下拉菜单另设“X+Y跟踪”,将同编号十字锁定在选定源的实际采样点:拖 X 线或交点沿时间移动,Y 自动落在源波形的实际采样点;拖 Y 线按目标电压寻找离当前时间最近的交越,并选择实际采样点。滚轮微调同样保持吸附。联动时保持采样点之间的时间间距,各 Y 分别跟随波形,不保持电压间距。切回“X+Y”恢复自由二维定位,不再需要单独的吸附开关。超出电压范围时取最近实际样本;源无数据时不显示虚假的交点。该模式增删任一轴时同步增删配对轴;联动或 Alt+拖动可整体移动所有配对。单独 X/Y 模式仍独立操作。</p>
<p>图中的读数框可以拖动,也可选左上/右上/隐藏。源无数据或参考记录不覆盖该时间点时显示 —,不要据此判定电压为零。</p>`],
['references','REF:冻结参考、虚拟通道与对比',`<p>选中 CH1 或 CH2 后按 <kbd>R</kbd> 冻结,生成 R1–R4。它是<strong>一份捕获数据的副本</strong>,不是额外物理通道,也不是仍在采集的信号。</p>
<ul><li>参考有独立颜色、V/div、偏移和 MEASURE 行;改变实时通道不改参考的数据。</li><li>点击参考曲线或左侧 R 标签选中,上下拖动调整位置,滚轮调整其刻度;REF 面板也能调整/归零。</li><li>底部常驻参考栏的 × 删除该条,“清除全部参考”或 Shift+R 全部删除。四条已满时不会自动覆盖旧参考。</li><li>参考保持捕获时的时间坐标。实时窗口改变后,参考可能只有一部分可见或完全在窗外,不代表被删除。</li><li>当前参考只在页面内存中,刷新/关闭页面会丢失。导出 CSV 前注意:当前 CSV 主要包含实时通道与 MATH,不包含独立参考记录。</li></ul>
<p class="example">先冻结调整前的 CH1,再改变低压电路参数。让两者使用相同的 V/div 进行幅度比较;独立移动参考可以避免两条曲线完全重叠。</p>`],
['analysis','MATH、FFT、余辉:进一步分析',`<p><strong>新版工作区:</strong>右栏高级采集、显示、快捷键及非活动触发预设可折叠。底部分析区上边缘可拖动改变高度,右侧按钮收起/展开,双击分隔条恢复自动高度。主波形下的历史时间轴可打开最近已保存录制、逐帧切换和拖动定位,不必离开 SCOPE;返回实时恢复设备控制。</p><p><strong>DECODE:</strong>当前可设置 CH1/CH2 门限和迟滞,预览 0/1 电平。固定当前帧后可观察局部电平。UART 解码与数据包列表已具备算法和界面结构,但当前原厂屏幕数据缺少独立原始采样与已验证时间信息,因此禁用字节解码,不将它宣传为已完成的逻辑分析仪。测量提示指出屏幕派生数据、削顶和周期不足等限制,不是精度认证。</p><dl><dt>MATH</dt><dd>支持 CH1+CH2、CH1−CH2、CH1×CH2,显示为品红。乘积单位是 V2,不自动等于功率。数学运算不提供输入隔离:CH1−CH2 不能让普通共地输入安全测量高压差分信号。</dd><dt>FFT</dt><dd>将时域波形分解为频率成分,当前跟随所选物理通道,使用 Hann 窗和最多 4096 点。频率分辨率约为采样率/N;不足 N 点、泄漏、噪声与混叠都会影响峰值。当前幅度归一化和 dBV 标定尚未完成计量校验,应作为探索性频谱,不作为校准频谱仪使用。</dd><dt>余辉</dt><dd>叠加历史曲线帮助观察波形分布。每个接收帧只加入一次,按经过时间移除旧帧。历史最多保留 120 帧,高帧率时可能短于所选时长;∞ 也是有上限的历史保留,并非无限内存。</dd></dl>`],
['acquire','Sample、Peak、Average:实际支持边界',`<p><strong>Sample</strong> 是普通采样,建议先用它。<strong>Peak</strong> 通常保留采样区间的最大/最小值,有助于发现窄毛刺,具体行为需要 HDS242 实测。</p>
<div class="warning"><strong>Average 尚未验证完整实现。</strong>当前只有来自原厂通用代码的平均次数命令,手册仅明确列出 Sample/Peak。4/16/64/128 按钮高亮不等于设备已进入平均模式。模拟器也没有真实模拟这些采集模式的效果。</div>
<p>原理上,多次平均适合稳定重复信号以降低随机噪声,但会减慢响应,也可能抹掉偶发异常。不要用尚未验证的 Average 设置判断设备噪声或抓一次性故障。</p>`],
['dmm','DMM、记录与导出',`<p><strong>DMM</strong> 页面显示数字万用表读数并画趋势。电压测量通常并联;电流测量需要正确端口、量程和串联接法。<strong>不要把电流档直接跨接电源。</strong>电阻/通断/二极管等测量要遵循设备手册,电路断电并按规定放电。</p>
<p>当前读数轮询、功能与量程命令已接入;HDS242 是否需要先在机身切换到 DMM,仍待验证。条形图当前是软件估算满刻度,不是可靠的设备量程回读;功能改变后应清零统计。</p>
<ul><li><strong>LOGGER</strong>:选择源、测量项与间隔,开始记录,再下载 CSV。当前在浏览器定时器中运行,后台节流可能改变间隔;DMM 被选为记录源时会持续轮询,超过 1.5 秒未更新、断连或回放中的值不记录。不适合无人值守的可靠长期记录。</li><li><strong>PNG</strong>:导出 PC 波形画布,不是整个窗口。</li><li><strong>截屏</strong>:将当前 PC 波形画布(含可见光标、参考曲线)导出为 JPG,附时间与刻度信息。不是整页截图,也不是仪器 LCD 截图;导出不附加模拟器或设备来源标识,连接模式请在主界面确认。</li><li><strong>CSV</strong>:当前帧时间、电压及已启用 MATH 数据,单位见列名和文件头;不保存整个应用状态。</li><li><strong>RECORD</strong>:由 Python 后端保存收到的波形帧,切换页面或最小化不影响录制。输入名称、选择间隔,点开始录制,再点停止并保存。每条上限 10,000 帧/32 MiB;队列丢帧会计数,采集错误会结束录制并保留数据。关闭 app 会结束录制。这不是屏幕视频,也不是连续无间隙 ADC 数据流。<br><strong>FILES</strong>:列出本地录制,支持打开、下载、改名和确认后删除;支持 HDS Studio .hdsrec v1 导入导出。原厂 OWON .bin、CSV 波形导入和图片管理仍未实现。<br><strong>回放</strong>:拖时间轴、逐帧前后移动、0.25×–20× 播放;实际速度受获取和绘图耗时限制。点在 SCOPE 中分析,可以用光标/测量和 CSV/JPG 导出。回放期间禁止设备控制,点返回实时恢复。录制可在回放时继续,导出使用录制设备身份。<br><strong>保存位置</strong>:项目 data/recordings.sqlite3。data 是正式数据目录,不能当临时文件清理。start-offline.cmd 无需设备即可查看。异常结束时已提交帧保留,下次启动把未完成记录标为 interrupted。</li></ul>`],
['troubleshoot','常见问题与快捷键',`<dl><dt>波形在跑、无法稳定</dt><dd>检查触发源、斜率和电平;先 Auto 找到波形,再 Normal 等待所需事件。噪声也会造成重复交越。</dd><dt>波形平直或不见了</dt><dd>检查通道是否开启、耦合是否 GND、探头连接、V/div、偏移与 RUN 状态。参考可能位于当前时间窗外。</dd><dt>电压相差十倍</dt><dd>先核对探头实体倍率与软件设置;若仍不符,保留原始 HEAD/采样数据排查倍率换算,不要凭曲线外观校准。</dd><dt>USB 连不上</dt><dd>关闭可能占用设备的原厂 DS_Wave,检查线缆、设备驱动和后端错误。能枚举 USB 不等于采集协议已验证。不要随意替换其他设备的驱动。</dd><dt>页面断开或数值不变</dt><dd>检查后端控制台是否还在运行、设备是否连接,以及 RUN/STOP。浏览器已连接不代表设备正在产生新数据。</dd><dt>SCPI 控制台</dt><dd>面向熟悉仪器命令的用户。查询通常以 ? 结尾,设置会修改设备;避免未知、复位或文件操作命令。帮助页本身不会发送任何命令。</dd></dl>
<table><tr><th>快捷键</th><th>作用</th></tr><tr><td>Space / S / A</td><td>Run/Stop、Single、设备自动设置</td></tr><tr><td>1 / 2</td><td>选 CH1/CH2</td></tr><tr><td>↑ ↓ / 滚轮</td><td>选中曲线的 V/div(含参考)</td></tr><tr><td>← → / Shift+滚轮</td><td>时基</td></tr><tr><td>C</td><td>切换光标开关</td></tr><tr><td>R / Shift+R</td><td>冻结所选物理通道/清除全部参考</td></tr><tr><td>F1 / Esc</td><td>打开帮助/关闭帮助</td></tr></table>
<p>白天/夜晚切换主题;A−/A+ 是界面缩放,不是波形幅度;“自动”缩放按窗口适配。鼠标拖动图中的读数框不会改变测量数据。</p>`]
];
const dialog=document.createElement('dialog');dialog.id='scopeHelp';dialog.setAttribute('aria-labelledby','helpTitle');
function renderHelp(){const en=HDSI18n.language==='en';const selected=en?window.HDS_HELP_EN:topics;
 const title=en?'Oscilloscope user guide':'示波器使用指南',subtitle=en?'HDS Studio · From connections to readings · Offline help':'HDS Studio · 从接线到读数 · 离线帮助';
 const intro=en?'Learn the measurement workflow, not just the buttons. No end-to-end HDS242 hardware acceptance test has been completed. Passing simulator tests does not establish hardware measurement accuracy.':'按目录学习测量方法,同时注意软件当前限制。尚无 HDS242 真机端到端验收;模拟器测试通过不代表硬件测量正确。';
 dialog.innerHTML=`<div class="help-head"><div><h2 id="helpTitle">${title}</h2><p>${subtitle}</p></div><button type="button" class="btn" id="helpClose">${en?'Close ×':'关闭 ×'}</button></div><div class="help-body"><nav aria-label="${en?'Help contents':'帮助目录'}">${selected.map(([id,title])=>`<a href="#help-${id}">${title}</a>`).join('')}</nav><article tabindex="0"><p class="help-intro">${intro}</p>${selected.map(([id,title,html])=>`<section id="help-${id}"><h3>${title}</h3>${html}</section>`).join('')}</article></div>`;
 dialog.querySelector('#helpClose').onclick=()=>dialog.close();
 dialog.querySelectorAll('nav a').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();dialog.querySelector(a.getAttribute('href')).scrollIntoView({block:'start'});}));
}
document.body.appendChild(dialog);renderHelp();
addEventListener('hds-language-change',renderHelp);
const open=()=>{if(!dialog.open)dialog.showModal();};
document.getElementById('btnHelp').addEventListener('click',open);
// Capture before application shortcuts: reading help must not run/stop or reconfigure the scope.
document.addEventListener('keydown',e=>{if(e.key==='F1'){e.preventDefault();e.stopImmediatePropagation();open();return;}if(dialog.open){e.stopImmediatePropagation();if(e.key==='Escape'){e.preventDefault();dialog.close();}}},true);
})();
