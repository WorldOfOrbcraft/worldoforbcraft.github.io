import {passages} from './eclipse'
import {icon,type Icon} from './symbols'
import type {EarthMode, EarthProjection} from './earth'
import type {NavigationTool} from './navigation'

export type Lang='zh'|'en'
export const modes:EarthMode[]=['natural','night','relief','thermal']
export const maps:EarthProjection[]=['orthographic','equal-earth','mercator']
export const powers:Exclude<NavigationTool,'pan'>[]=['auto','impact','rift','tsunami','storm','volcano','quake','uplift','erode','heat','cool']
export const labels={
  natural:['自然','Natural'],night:['夜光','Night'],relief:['地形','Relief'],thermal:['热力','Thermal'],
  orthographic:['地球','Globe'],'equal-earth':['等积地球','Equal Earth'],mercator:['墨卡托','Mercator'],
  auto:['随手势','By gesture'],impact:['陨石','Meteor'],rift:['撕裂','Rift'],tsunami:['海啸','Tsunami'],storm:['气旋','Cyclone'],
  volcano:['火山','Volcano'],quake:['地震','Quake'],uplift:['隆升','Uplift'],erode:['侵蚀','Erode'],heat:['升温','Heat'],cool:['降温','Cool'],
  layers:['图层','Layers'],time:['光照','Light'],forces:['施力','Forces'],ancient:['古地球','Deep time'],info:['关于地球','About Earth'],
  coasts:['海岸线','Coastlines'],borders:['国界','Borders'],cities:['城市','Cities'],rivers:['河流','Rivers'],lakes:['湖泊','Lakes'],grid:['经纬网','Graticule'],
  lighting:['昼夜分界','Day and night'],atmosphere:['大气','Atmosphere'],remote:['联网加载近景','Online close-ups'],
} satisfies Record<string,[string,string]>
export const flags=['coasts','lakes','rivers','borders','cities','grid','lighting','atmosphere','remote'] as const
export type Flag=typeof flags[number]
export type Panel='layers'|'time'|'forces'|'info'
export const panels:Panel[]=['layers','time','forces','info']
export const label=(lang:Lang,id:keyof typeof labels)=>labels[id][lang==='zh'?0:1]

// Only the fixed strings in this module enter markup. Geography and data sources use textContent.
export function chrome(lang:Lang){
 const t=(zh:string,en:string)=>lang==='zh'?zh:en
 const l=(id:keyof typeof labels)=>label(lang,id)
 const tool=(key:string,glyph:Icon,txt:string,cls='',caption=false,props='')=>
  `<button type="button" id="${key}" class="tool ${cls}" title="${txt}" aria-label="${txt}" ${props}>${icon(glyph)}${caption?'<span>'+txt+'</span>':''}</button>`
 const open=(id:Panel,caption=true)=>tool(id,id,l(id),'panel-launch',caption,'aria-controls="panel-'+id+'" aria-expanded="false"')
 const toggle=(id:Flag)=>`<label class="switch"><span>${l(id)}</span><input type="checkbox" id="${id}" role="switch"></label>`
 const range=(key:string,title:string,min:number,max:number,step=1)=>`<label class="range"><span>${title}<output id="${key}Out" for="${key}"></output></span><input id="${key}" type="range" min="${min}" max="${max}" step="${step}"></label>`
 const box=(id:Panel,content:string)=>`<section class="panel glass" hidden id="panel-${id}" aria-labelledby="${id}-title">
   <div class="panel-head"><h2 id="${id}-title">${l(id)}</h2>${tool('hide-'+id,'close',t('收起','Close'),'hide-panel')}</div>
   ${content}</section>`
 const choices=(items:(keyof typeof labels)[],what:string)=>items.map(key=>`<button data-${what}="${key}" type="button">${l(key)}</button>`).join('')
 return `<header>
  <div class="brand"><span>ORBCRAFT</span><i></i><b>${t('地球','Earth')}</b></div>
  <div class="head-actions">
   <div id="finder">
    <label id="query" class="glass">${icon('search')}<input type="search" id="search" aria-controls="results" aria-expanded="false" aria-label="${t('搜索城市或经纬度','Search city or coordinates')}" placeholder="${t('城市或经纬度','Find a place')}" autocomplete="off" spellcheck="false"><kbd>/</kbd></label>
    ${tool('show-search','search',t('搜索','Search'),'glass')}
    <div id="results" class="glass" hidden></div>
   </div>
   <div class="glass extras">
    ${tool('link','link',t('复制视角链接','Copy view link'))}
    ${tool('download','download',t('保存图片','Save image'))}
    ${tool('full','full',t('全屏','Full screen'))}
    <button id="language" type="button" title="${t('English','简体中文')}">${t('EN','中')}</button>
    ${open('info',false)}
   </div>
  </div>
 </header>
 <nav class="rail" aria-label="${t('探索工具','Explore')}">
   <div class="glass">${open('layers')+open('time')+open('forces')}</div>
   ${tool('ancient','ancient',l('ancient'),'glass',true)}
 </nav>
 <div class="glass zoom">${tool('home','home',t('回到全景','Whole Earth'))}${tool('plus','plus',t('放大','Zoom in'))}${tool('minus','minus',t('缩小','Zoom out'))}</div>
 <div class="bottom">
   <div class="hint" id="hint"></div>
   <div class="glass" id="passage" hidden>
    ${tool('play-shadow','play',t('回放 3 小时','Replay 3 hours'))}
    <label><span><span id="passage-title"></span><output id="minutesOut" for="minutes" dir="ltr"></output></span>
     <input type="range" id="minutes" min="-90" max="90" step="1" aria-label="${t('月影过境时间','Eclipse time')}">
    </label>
    ${tool('close-passage','close',t('收起回放','Close replay'))}
   </div>
   <div class="glass modes" role="group" aria-label="${t('底图','Base map')}">
    ${modes.map(mode=>`<button type="button" data-mode="${mode}">${icon(mode)}<span>${l(mode)}</span></button>`).join('')}
   </div>
 </div>
 <div class="locator">
  <button type="button" id="locate" aria-controls="panel-time" title="${t('调整光照时间','Adjust illumination time')}"><i></i><time id="utc"></time></button>
  <div id="coord" dir="ltr"></div><div id="scale"><span></span><output></output></div>
 </div>
 <div id="probe" class="glass" hidden>
   <div class="panel-head"><h2 id="place"></h2>${tool('unpin','close',t('取消标记','Remove pin'))}</div>
   <div id="location" dir="ltr"></div><strong id="height"></strong>
   <div id="spill"></div><div id="eclipse-probe"></div><div id="sim"></div><small id="probe-source"></small>
   <button type="button" id="approach" class="text-button">${t('拉近这里','Zoom to point')} ${icon('arrow')}</button>
 </div>
 <div class="status" aria-live="polite"><span id="backend"></span><span id="quality"></span></div>
 ${box('layers',`
  <div class="section">
   <h3>${t('投影','Projection')}</h3>
   <div class="segmented">${choices(maps,'map')}</div>
   ${range('sea',t('海平面','Sea level'),-1000,200)}
   <div class="ticks">${[-1000,-120,0,65].map(n=>`<button data-sea="${n}">${n>0?'+':''}${n} m</button>`).join('')}</div>
   <p id="hydro-note"></p>
   <button class="text-button" type="button" data-age="mediterranean">${t('分开调整地中海东西盆地','Explore the two Mediterranean basins')} ${icon('arrow')}</button>
  </div>
  <div class="section pairs">${flags.slice(0,6).map(toggle).join('')}</div>
  <div class="section">${toggle('remote')}<p>${t('放大后按需向 NASA、NOAA 和 OpenTopography 请求所看区域。陆地表面模型最细约 30 m，海床最细 15″。','At close range, request the visible area from NASA, NOAA and OpenTopography. Up to 30 m land samples and 15″ seabed.')}</p><small id="detail-note"></small></div>`)}
 ${box('time',`
  <div class="section">
   <label class="date">${t('光照时刻','Illumination')} · UTC<input id="instant" type="datetime-local" min="2000-01-01T01:00" max="2050-12-31T23:00"></label>
   ${range('hours',t('时刻','Time of day'),0,1439)}
   <div class="row"><button type="button" class="button" id="now">${t('此刻','Now')}</button><button type="button" class="button" id="clock"></button></div>
   <p id="ephemeris"></p><p id="ephemeris-warning"></p>
  </div>
  <div class="section">
   <div>${t('月影过境','Solar eclipses')}</div>
   <div class="row">${passages.map(e=>`<button type="button" class="button" id="${e.id}">${t(e.zh,e.en)}</button>`).join('')}</div>
   <p id="shadow-note"></p>
  </div>
  <div class="section">${toggle('lighting')+toggle('atmosphere')+range('clouds',t('云层','Cloud cover'),0,100)}
   <p>${t('日期控制日照方向。地表、云与夜光分别为 2004、2002 和 2016 年的合成影像。','The date sets the Sun’s direction. Surface, cloud and night imagery are composites from 2004, 2002 and 2016.')}</p>
  </div>`)}
 ${box('forces',`
  <div class="section">
   <button type="button" id="arm" class="button primary"></button>
   <p>${t('按住 Q 或开启施力。轻点落陨石，慢划撕裂地表，快甩掀浪，绕圈卷起风暴。右键和双指始终移动视角。','Hold Q or enable forces. Tap for a meteor, drag for a rift, flick for a wave or circle for a cyclone. Right drag or two fingers move the camera.')}</p>
   <div class="tools">${choices(powers,'power')}</div>
   ${range('strength',t('强度','Strength'),.2,3,.1)+range('radius',t('作用半径','Radius'),.5,18,.5)}
   <div class="row"><button class="button" id="undo">${icon('undo')}${t('撤回','Undo')}</button><button class="button" id="reset">${t('清除扰动','Clear effects')}</button></div>
   <p>${t('互动为示意模拟。撤回会按原顺序重放其余施力，观测数据始终保留原值。','Illustrative simulations. Undo replays the remaining strokes in order. The observations stay intact.')}</p>
  </div>`)}
 ${box('info',`
  <div class="section">
   <h3>${t('控制','Controls')}</h3>
   <p>${t('拖动转动地球。滚轮或双指缩放，点选地面读取高程与海洋连通水位。按住 Q 绘制扰动，Esc 取消。','Drag to turn Earth. Scroll or pinch to zoom. Tap to inspect elevation and ocean access. Hold Q to draw a force. Escape cancels.')}</p>
   <div class="row mobile-actions"><button id="copy-small" class="button">${t('复制视角','Copy view')}</button><button id="save-small" class="button">${t('保存图片','Save PNG')}</button></div>
  </div>
  <div class="section">
   <h3>${t('古地球','Ancient Earth')}</h3>
   <div class="jump">${([['scotese',t('大陆漂移','Continental drift')],['paleomist',t('冰期地球','Ice sheets')],['messinian',t('地中海干涸','Messinian drawdown')],['paratethys',t('副特提斯巨湖','Paratethys megalake')],['agassiz',t('阿加西冰湖','Lake Agassiz')],['megachad',t('巨乍得湖','Lake Mega-Chad')],['bonneville',t('博纳维尔湖','Lake Bonneville')],['aral',t('咸海退缩','Aral Sea')],['shelves',t('陆桥与海峡','Land bridges')],['mediterranean',t('降水位实验','Basin experiment')]]).map(([id,name])=>`<button data-age="${id}">${name}${icon('arrow')}</button>`).join('')}</div>
  </div>
  <div class="section">
   <h3>${t('资料与精度','Data & resolution')}</h3>
   <p id="sources"></p>
   <p>${t('热力、海平面变化和自然力均为模拟。不可用于导航。','Temperature, sea-level changes and forces are illustrative. Not for navigation.')}</p>
   <div class="links"><a href="./credits.html" target="_blank" rel="noopener">${t('来源与署名','Credits')}</a>
   <a href="https://github.com/WorldOfOrbcraft" target="_blank" rel="noopener">GitHub ↗</a></div>
  </div>`)}
 <button type="button" class="armed glass" id="release" hidden></button>`
}
