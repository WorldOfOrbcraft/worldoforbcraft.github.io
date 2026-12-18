import {formatCoverage,lunarShadow,obscuration,passageAt,passages,span} from './eclipse'
import {createEarthLighting, lightingRange, type EarthLighting} from '@dajiaohuang/orbcraft/geodesy/earth-lighting'
import {createEarth, type Earth} from './earth'
import {surfaceWater} from './surfaceWater'
import {earthDisplay} from './earthDisplay'
import {createCanvasEarth} from './canvasEarth'
import {createDetailController} from './detailController'
import {loadOverview} from './elevation'
import {fetchVerified} from '@dajiaohuang/orbcraft/data/verified'
import {createGeography, type City} from './geography'
import {createNavigation,projectionFor} from './navigation'
import {chrome, label, flags, maps, modes, panels, powers, type Panel} from './chrome'
import {icon} from './symbols'
import {readSession, viewHash, fitZoom, constrainLatitude, coords, clamp, type Position} from './viewState'
import {createForceChannel, EARTH_RADIUS_M, formatForceProbe, readForceProbe} from '@dajiaohuang/orbcraft/simulation/forces'
import {earthHistory,forceBed} from './disturbances'
import {mark, scaleBar, sky, snapshot} from './scene'
import {finder} from './finder'
import {isAtlasMode, readAtlasTarget, type AtlasTarget} from '@dajiaohuang/orbcraft/paleo/navigation'

const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T
const input=(id:string)=>el<HTMLInputElement>(id)
const say=(id:string,value:string)=>{const n=el(id);if(n.textContent!==value)n.textContent=value}
const readout=(id:string,value:string)=>{if(input(id).value!==value)input(id).value=value}
const on=(id:string,handler:()=>void)=>{el(id).onclick=handler}

function start(){
  const state=readSession(location.hash,innerWidth,innerHeight,navigator.language)
  const {view,layers}=state
  const t=(zh:string,en:string)=>state.lang==='zh'?zh:en
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const world=el<HTMLCanvasElement>('earth'),stars=el<HTMLCanvasElement>('sky')
  const navCanvas=el<HTMLCanvasElement>('input'),vector=el<HTMLCanvasElement>('vectors')
  const vec=vector.getContext('2d')!,overlay=navCanvas.getContext('2d')!
  let last=0,raf=0,active=true,dirty=true,geographyDirty=true,vectorDirty=true,interfaceDirty=true,moving=false,modal=false
  let selected:City|undefined,hover:Position|undefined,panel:Panel|undefined
  let lng:ReturnType<typeof finder>,uiAbort=new AbortController()
  const session=new AbortController(),{signal}=session
  let keyHeld=false,enabled=false,power:typeof powers[number]='auto',strength=1,radius=5
  let panned=false,hintTimer:number|undefined,toastTimer:number|undefined
  let replay=!!passageAt(state.utc)
  let daySpeed=0,playUntil=0,live=false,light:EarthLighting|undefined,lightAt:ReturnType<typeof createEarthLighting>|undefined
  let firstLight=true,glost=false,pointNeedsTile=Boolean(state.point),clockFault=false
  let geo=projectionFor(view),showingProbe=false
  let ratio=1,renderRatio=1,frameTime=0
  function toast(text:string){
    say('toast',text);clearTimeout(toastTimer)
    toastTimer=window.setTimeout(()=>say('toast',''),3200)
  }
  function wake(){
    if(!raf&&active&&!document.hidden&&!modal)raf=requestAnimationFrame(tick)
  }
  function change(){dirty=true;interfaceDirty=true;wake()}
  function vectorsChanged(){vectorDirty=true;interfaceDirty=true;wake()}
  function detailChanged(){vectorDirty=true;change()}
  function cameraChanged(){
    geographyDirty=true;vectorDirty=true;change()
    hover=undefined
  }
  function moved(){
    if(!panned){
      panned=true
      hintTimer=window.setTimeout(()=>el('hint').classList.add('dim'),2500)
    }
    cameraChanged()
  }
  // Forces change the fields only; the planet shows them, and nothing is drawn over it.
  const full=()=>toast(t('撤回或清除后可继续施力','Undo or clear the field to continue'))
  const fields=createForceChannel({
    create:earthHistory,
    worker:typeof Worker==='function'?()=>new Worker('./app/force-worker.js',{type:'module'}):undefined,
    wake(){
      dirty=true
      if(!fields.active)interfaceDirty=true
      wake()
    },
    onRefusal(operation){
      if(operation==='add')full()
      else if(operation==='bed')toast(t('历史记录已满，清除施力后将更新地形。','History full. Clear the field to update the terrain.'))
      else toast(t('更早的施力已超出回放范围，当前地表保持不变。','That stroke is outside the replay history. The surface is unchanged.'))
    },
    onFailure(error,recoverable){
      console.warn('Earth force worker unavailable',error)
      if(!recoverable)toast(t('施力计算已中断，清除后可重新开始。','Simulation interrupted. Clear the field to start again.'))
    },
  })
  const details=createDetailController(detailChanged)
  const geography=createGeography(vectorsChanged)
  let overview:Int16Array|undefined
  const surface=surfaceWater(signal,change)
  window.addEventListener('online',surface.retry,{signal})
  const hardware=createEarth(world,change,{deferCompile:true})
  const display=earthDisplay(world,hardware,canvas=>createCanvasEarth(canvas,change))
  function selectEarth(capture=false):Earth {
    const renderer=display.select(view.projection,glost,capture)
    if(!renderer)throw new Error(t('此浏览器无法显示地图','No canvas renderer available'))
    return renderer
  }
  let earth=selectEarth()
  const casting=()=>keyHeld||enabled
  const nav=createNavigation(navCanvas,{
    view:()=>view,changed:moved,
    tool:()=>casting()?power:'pan',strength:()=>strength,radius:()=>radius,
    interacting:busy=>{moving=busy;wake();change()},
    hover:(ll)=>{hover=ll?{lon:ll[0],lat:ll[1]}:undefined;interfaceDirty=true;wake()},
    tap:([lon,lat],[x,y])=>{
      const city=geography.hit(x,y)
      pin(city??{lon,lat},city)
    },
    cast:event=>{
      if(!fields.add(event)){full();return}
      change()
    },
  })
  function resize(){
    const wasFit=Math.abs(view.zoom-fitZoom(view))<.01
    view.width=Math.max(1,innerWidth);view.height=Math.max(1,innerHeight)
    if(wasFit)view.zoom=fitZoom(view)
    ratio=Math.min(2,Math.max(1,devicePixelRatio||1),Math.sqrt(12000000/(view.width*view.height)))
    renderRatio=Math.min(ratio,Math.sqrt(8200000/(view.width*view.height)))
    const base=display.canvas
    for(const canvas of [base,stars,vector,navCanvas]){
      const dpr=canvas===base?renderRatio:ratio
      canvas.width=Math.max(1,Math.round(view.width*dpr));canvas.height=Math.max(1,Math.round(view.height*dpr))
    }
    sky(stars,ratio)
    for(const c of [vec,overlay])c.setTransform(ratio,0,0,ratio,0,0)
    cameraChanged()
  }
  function computeLighting(){
    if(lightAt){
      light=lightAt(state.utc)
      view.sun=light.sun
      view.eclipse=lunarShadow(light)
    }
    change()
  }
  async function loadLight(){
    try{
      const buffer=await fetchVerified({url:'assets/lighting/earth.bin',bytes:830472,
        sha256:'d094a9cc824ceef36780278d3296afc4e2609cb07700e46dd0e8a8cb3f832b26'},
        {signal,maximumBytes:830472,timeoutMs:15_000})
      lightAt=createEarthLighting(buffer)
      computeLighting()
    }catch{
      if(!signal.aborted){clockFault=true;layers.lighting=view.lighting=false;input('lighting').checked=false;change()}
    }
  }
  function updateGeo(){
    geo=projectionFor(view)
    el('stage').classList.toggle('closeup',view.zoom>fitZoom(view)+.45)
    const scale=scaleBar(view,fields.field?.radiusM??EARTH_RADIUS_M)
    el('scale').hidden=!scale
    if(scale){
      el('scale').querySelector('span')!.style.width=scale.width+'px'
      el('scale').querySelector('output')!.textContent=scale.label
    }
    geographyDirty=false
  }
  function drawVectors(){
    vec.clearRect(0,0,view.width,view.height)
    const fine=details.drawCoasts(vec,geo,layers)
    geography.draw(vec,geo,{cities:layers.cities,borders:layers.borders,rivers:layers.rivers,
      coasts:layers.coasts&&!fine,lakes:layers.lakes&&!fine},state.lang,selected)
    if(state.point)mark(vec,view,state.point)
    vectorDirty=false
  }
  function renderBase(capture=false){
    const selected=selectEarth(capture)
    if(selected!==earth){earth=selected;interfaceDirty=true}
    const webgl=display.webgl
    details.update(view,{moving,remote:layers.remote,webgl,coasts:layers.coasts,lakes:layers.lakes})
    const coverage=surface.sample(earth.stats().resolution,earth.waterLimit?.()??2048,view.zoom,moving)
    earth.render(view,fields.field,overview,details.details,coverage)
    const w=String(coverage?.width??0)
    if(display.canvas.dataset.waterWidth!==w)display.canvas.dataset.waterWidth=w
    if(firstLight&&(earth.stats().resolution||overview)){
      firstLight=false;el('loading').hidden=true
    }
    dirty=false
  }
  function tick(now:number){
    raf=0
    if(!active||document.hidden||modal)return
    const dt=last?Math.min(.10,Math.max(0,(now-last)*.001)):1/60
    last=now
    const camera=nav.step(dt)
    if(daySpeed){
      state.utc=Math.min(playUntil,state.utc+dt*daySpeed)
      if(state.utc>=playUntil)daySpeed=0
      computeLighting()
    }
    if(fields.active){
      if(fields.tick(dt))dirty=true
      if(state.point&&!fields.active)interfaceDirty=true
    }
    if(geographyDirty)updateGeo()
    if(dirty)renderBase()
    if(vectorDirty)drawVectors()
    if(interfaceDirty||now-frameTime>180){readouts();frameTime=now;interfaceDirty=false}
    if(camera||daySpeed||(fields.active&&!fields.waiting)||dirty||vectorDirty)wake()
    else if(!raf&&!fields.waiting)last=0
  }

  function updateProbe(){
    const p=state.point
    showingProbe=Boolean(p)
    el('probe').hidden=!p
    if(!p)return
    const here=details.probe(p.lon,p.lat,pointNeedsTile)
    pointNeedsTile=false
    say('place',selected?(state.lang==='zh'?selected.zh||selected.name:selected.name):t('地表采样','Surface sample'))
    say('location',coords(p.lon,p.lat,5))
    const covered=obscuration(view.eclipse,p.lon,p.lat)
    say('eclipse-probe',covered||passageAt(state.utc)?t('日面遮挡 ','Solar disc covered ')+formatCoverage(covered):'')
    say('height',here?Math.round(here.height).toLocaleString(state.lang)+' m':t('读取高程…','Reading height…'))
    // Report a single solver cell. The elevation and spill measurements above and below
    // retain their own finer resolution and datum even while a wave or vent is active.
    const cell=fields.field?readForceProbe(fields.field,p.lon,p.lat):null
    const sim=formatForceProbe(cell,state.lang)
    say('sim',cell&&sim?t('模拟网格 ','Model grid ')+cell.widthDeg.toPrecision(2)+'° · '+sim:'')
    const spill=here?.spill
    const depth=spill===undefined?'':Number.isFinite(spill)?t('网格通海水位 ','Ocean access on grid ')+(spill>0?'+':'')+spill+' m · '+here!.spillArcSeconds+'″':t('网格内没有通海路径','No ocean path on this grid')
    say('spill',depth)
    const source=here?.source.replace(' (assets/hydro)','')??''
    const spacing=here&& !source.includes(here.arcSeconds+'″')?' · '+Number(here.arcSeconds.toPrecision(3))+'″':''
    say('probe-source',here?source+spacing+' · '+here.datum:'')
  }
  function readouts(){
    const p=hover??{lon:view.longitude,lat:view.latitude}
    say('coord',coords(p.lon,p.lat,view.zoom>=8?4:2))
    const stamp=new Date(state.utc).toISOString().slice(0,16)
    say('utc',stamp.replace('T','  ')+' UTC')
    if(state.point||showingProbe)updateProbe()
    const stats=earth.stats(),extra=details.stats()
    const compiling=!glost&&!display.webgl&&hardware?.programStatus?.(view.projection)==='compiling'
    const busy=compiling||stats.pending>0||extra.busy||surface.loading
    el('quality').classList.toggle('loading',busy)
    const resolution=stats.resolution?stats.resolution+' px':''
    const metric=[resolution,extra.summary].filter(Boolean).join(' · ')
    say('backend',glost?t('正在恢复图形设备','Restoring graphics'):compiling?t('正在准备高清地表','Preparing high-resolution surface'):(display.webgl?'':t('兼容模式 · 精细高程见探针','Canvas · fine DEM in probe')))
    say('quality',view.zoom>3||view.mode==='relief'||layers.remote?metric:busy?t('细化中','Refining'):'')
    const playing=daySpeed>0,passage=passageAt(state.utc)
    const visible=view.lighting&&(view.mode==='natural'||view.mode==='relief')
    const fraction=obscuration(view.eclipse,view.longitude,view.latitude)
    el('passage').hidden=!replay||!passage||!light||!visible||!!panel
    if(replay&&passage){
      readout('minutes',String(Math.round((state.utc-passage.utc)/60_000)))
      input('minutes').setAttribute('aria-valuetext',stamp.slice(11)+' UTC')
      say('passage-title',t(passage.zh,passage.en))
      say('minutesOut',t('中心 ','Centre ')+formatCoverage(fraction))
      const button=el('play-shadow')
      button.title=playing?t('暂停','Pause'):state.utc===passage.utc||state.utc===passage.utc+span?t('回放 3 小时','Replay 3 hours'):t('播放至过境结束','Play to end')
      button.setAttribute('aria-label',button.title)
      if(button.dataset.playing!==String(playing)){
        button.dataset.playing=String(playing)
        button.innerHTML=icon(playing?'pause':'play')
      }
    }
    if(panel==='time'){
      if(document.activeElement!==input('instant'))readout('instant',stamp)
      if(document.activeElement!==input('hours'))readout('hours',String(Math.floor(state.utc/60000)%1440))
      say('hoursOut',stamp.slice(11)+' UTC')
      say('ephemeris',light?t('月相亮面 ','Moon illuminated ')+Math.round(light.illuminated*100)+'% · '+t('月距 ','Distance ')+Math.round(light.moonDistanceKm).toLocaleString(state.lang)+' km':clockFault?t('天文数据载入失败。已关掉日照。','Ephemeris unavailable. Lighting is off.'):t('正在读取星历','Reading ephemeris'))
      say('ephemeris-warning',state.utc>=Date.UTC(2027,11,18)?t('该日期使用固定自转时差，日照方位误差未知。','The Earth rotation offset is frozen for this date. Direction error is unknown.'):'')
      for(const e of passages)input(e.id).disabled=!light
      say('shadow-note',!light?'':passage||fraction?
        t('视野中心 · 日面遮挡 ','At centre · Solar disc covered ')+formatCoverage(fraction)+
          (visible?'':t('。在自然或地形模式下开启日照可见月影。','. Enable lighting in Natural or Relief to see the shadow.')):
        t('选择日期前往中心线，点按地表可查看当地日面遮挡比例。','Choose a date to fly to the central line. Tap the map to sample local coverage.'))
      if(el('clock').dataset.playing!==String(playing)){
        el('clock').dataset.playing=String(playing)
        el('clock').innerHTML=icon(playing?'pause':'play')+(playing?t('暂停','Pause'):t('播放一天','Play day'))
      }
      el('now').setAttribute('aria-pressed',String(live))
      for(const id of ['clock','now','instant','hours','lighting'])input(id).disabled=!light
    }
    if(panel==='forces'){
      input('undo').disabled=input('reset').disabled=fields.count===0
    }
    if(panel==='layers'){
      say('detail-note',[metric,extra.errors.length?t('部分图层不可用，保留现有数据。','Some layers are unavailable. Showing the last usable level.'):''].filter(Boolean).join(' · '))
      const cpu=earth.hydroStats?.(),gpu=earth.detailStats?.().layers
      const access=cpu?.overview||cpu?.regional||gpu?.hydro||gpu?.regional
      say('hydro-note',access?t('按海水连通性计算。放大后使用 60″ 网格，窄海峡与堤坝可能缺失。','Uses ocean connectivity. Regional data at 60″ can miss narrow straits and dykes.'):t('简化水位预览，仅按地势着色。','Elevation-only water preview.'))
    }
    if(panel==='info'){
      const credits=['NASA Earth Observatory · Blue Marble 2004 / 2002 · Black Marble 2016',
        t('静态水域 · NASA 地球观测站 Blue Marble / MODIS 分类，局部河岸和内陆水域可能与影像年代不同。',
          'Static water coverage · NASA Earth Observatory Blue Marble / MODIS. Inland water and shorelines may differ from the image date.'),
        t('施力模型 · 里海约 −29 米，五大湖部分湖盆取 NOAA 低水位基准。细小湖泊可能低于网格分辨率。',
          'Force model · Caspian approximately −29 m. Selected Great Lakes use NOAA low-water datums. Small lakes can fall below grid resolution.'),
        'NOAA NCEI ETOPO 2022 · Natural Earth · JPL DE440s · IERS / ERFA',...extra.credits]
      say('sources',credits.join('\n\n'))
    }
  }
  function updateFocus(){
    el('stage').classList.toggle('casting',casting())
    el('release').hidden=!casting()
    say('release',label(state.lang,power)+'  ·  '+(keyHeld?t('松开 Q 退出','Release Q'):t('退出施力','Stop')))
    el('arm').setAttribute('aria-pressed',String(enabled))
    say('arm',enabled?t('恢复转动','Return to camera'):t('开启施力','Enable forces'))
    say('hint',casting()?t('轻点撞击　慢划裂谷　快甩海啸　画圈风暴','Tap to strike · Drag to split · Flick a wave · Circle a storm'):
      view.mode==='thermal'?t('模拟热力分布','Illustrative temperature field'):
      t('拖动旋转　滚轮缩放　按住 Q 施力','Drag to turn   ·   Scroll to zoom   ·   Hold Q for forces'))
    el('hint').classList.toggle('dim',panned&&!casting()&&view.mode!=='thermal')
    for(const [data,value] of [['mode',view.mode],['power',power],['map',view.projection],['sea',String(view.seaLevel)]] as const)
      for(const button of document.querySelectorAll<HTMLElement>('[data-'+data+']'))button.setAttribute('aria-pressed',String(button.dataset[data]===value))
    interfaceDirty=true;wake()
  }
  function setPanel(next?:Panel){
    panel=next
    el('stage').classList.toggle('panel-open',Boolean(panel))
    for(const id of panels){
      el('panel-'+id).hidden=id!==panel
      el(id).setAttribute('aria-expanded',String(id===panel))
    }
    if(panel){lng?.close();readouts()}
    interfaceDirty=true;wake()
  }
  function arm(value:boolean){
    nav.cancel()
    enabled=value
    if(value){unpin();setPanel()}
    updateFocus()
  }
  function unpin(){
    selected=undefined;state.point=undefined;el('probe').hidden=true;vectorsChanged()
  }
  function pin(point:Position,city?:City){
    state.point={lon:point.lon,lat:point.lat};selected=city
    pointNeedsTile=true
    setPanel()
    vectorsChanged()
  }
  function fly(lon:number,lat:number,zoom:number){
    if(reduced.matches){nav.stop();Object.assign(view,{longitude:lon,latitude:constrainLatitude(view.projection,lat),zoom});cameraChanged()}
    else{nav.fly(lon,lat,zoom);wake()}
  }
  function setDate(utc:number,real=false){
    if(!Number.isFinite(utc)||utc<lightingRange[0]||utc>lightingRange[1]){
      toast(t('日期超出星历范围','Date outside ephemeris range'));return
    }
    live=real;daySpeed=0;state.utc=utc;computeLighting()
  }
  function resetView(){unpin();fly(29,23,fitZoom(view))}
  function stopCast(){
    keyHeld=false;arm(false)
  }
  async function openAtlas(target:AtlasTarget={series:'scotese'}){
    if(modal)return
    setPanel();stopCast();nav.stop();modal=true
    try{
      const {openPaleoExplorer}=await import('@dajiaohuang/orbcraft/paleo/explorer')
      await openPaleoExplorer({baseUrl:'./packs/paleo/',...target,lang:state.lang,signal,
        worker:()=>new Worker('./app/atlas-worker.js',{type:'module'})})
    }catch(error){toast(t('无法打开古地球图集','Could not open ancient Earth')+' · '+String(error))}
    finally{modal=false;last=0;change();el('ancient').focus({preventScroll:true})}
  }
  function saveImage(){
    try{
      if(geographyDirty)updateGeo()
      renderBase(true)
      if(vectorDirty)drawVectors()
      void snapshot([stars,display.canvas,vector,navCanvas],'orbcraft-'+view.mode+'.png')
        .catch(()=>toast(t('保存图片失败','Could not save PNG')))
    }catch{toast(t('无法读取当前画面','Could not capture this frame'))}
  }
  async function copyLink(){
    const url=location.origin+location.pathname+viewHash(state)
    try{
      await navigator.clipboard.writeText(url)
      toast(t('视角链接已复制，不包含临时扰动','View copied. Temporary forces are local.'))
    }catch{window.prompt(t('复制视角链接','Copy view link'),url)}
  }

  function bind(){
    uiAbort.abort();uiAbort=new AbortController()
    document.documentElement.lang=state.lang==='zh'?'zh-Hans':'en'
    document.title=t('地球','Earth')+' · Orbcraft'
    navCanvas.setAttribute('aria-label',t('地球，方向键平移，加减键缩放，按 Q 施力','Earth. Arrows pan, plus and minus zoom. Hold Q for forces.'))
    el('hud').innerHTML=chrome(state.lang)
    lng=finder(geography,state.lang,(p,city)=>{
      stopCast();pin(p,city);fly(p.lon,p.lat,Math.max(7,view.zoom))
    },uiAbort.signal)
    for(const name of panels){
      on(name,()=>setPanel(panel===name?undefined:name))
      on('hide-'+name,()=>{setPanel();el(name).focus({preventScroll:true})})
    }
    for(const name of flags){
      input(name).checked=layers[name]
      input(name).onchange=()=>{
        layers[name]=input(name).checked
        if(name==='lighting'||name==='atmosphere'||name==='grid')view[name]=layers[name]
        detailChanged()
      }
    }
    function slider(id:string,initial:number,update:(value:number)=>string){
      const node=input(id)
      node.value=String(initial)
      const sync=()=>{say(id+'Out',update(node.valueAsNumber));change()}
      node.oninput=sync;sync()
      return (value:number)=>{node.value=String(value);sync()}
    }
    const sea=slider('sea',view.seaLevel,n=>{view.seaLevel=n;return (n>0?'+':'')+n+' m'})
    slider('clouds',Math.round(view.clouds*100),n=>{view.clouds=n/100;return n+'%'})
    slider('strength',strength,n=>{strength=n;return n.toFixed(1)+' ×'})
    slider('radius',radius,n=>{radius=n;return n+'°'})
    for(const button of document.querySelectorAll<HTMLElement>('[data-age]'))button.onclick=()=>{const series=button.dataset.age;if(isAtlasMode(series))void openAtlas({series})}
    for(const button of document.querySelectorAll<HTMLElement>('[data-sea]'))button.onclick=()=>{sea(Number(button.dataset.sea));updateFocus()}
    input('sea').addEventListener('input',updateFocus)
    for(const m of modes)document.querySelector<HTMLElement>('[data-mode='+m+']')!.onclick=()=>{view.mode=m;updateFocus();change()}
    for(const m of maps)document.querySelector<HTMLElement>('[data-map='+m+']')!.onclick=()=>{
      if(m===view.projection)return
      nav.stop()
      const fit=view.zoom<=fitZoom(view)+.12
      view.projection=m
      view.latitude=constrainLatitude(m,view.latitude)
      if(fit)view.zoom=fitZoom(view)
      cameraChanged();updateFocus()
    }
    for(const p of powers)document.querySelector<HTMLElement>('[data-power='+p+']')!.onclick=()=>{power=p;arm(true)}
    on('language',()=>{
      state.lang=state.lang==='zh'?'en':'zh'
      bind();vectorsChanged()
    })
    on('link',copyLink);on('copy-small',copyLink)
    on('download',saveImage);on('save-small',saveImage)
    el('full').hidden=!document.fullscreenEnabled
    on('full',()=>{void (document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()).catch(()=>toast(t('当前环境不支持全屏','Full screen unavailable')))})
    on('ancient',()=>void openAtlas())
    on('locate',()=>setPanel(panel==='time'?undefined:'time'))
    on('unpin',unpin)
    on('approach',()=>{const p=state.point;if(p)fly(p.lon,p.lat,Math.min(14,Math.max(7,view.zoom+2)))})
    on('home',resetView)
    on('plus',()=>{nav.zoom(2);wake()})
    on('minus',()=>{nav.zoom(.5);wake()})
    on('arm',()=>arm(!enabled))
    on('release',stopCast)
    on('undo',()=>{
      if(!fields.undo()&&fields.count)toast(t('更早的施力已超出回放范围，当前地表保持不变。','That stroke is outside the replay history. The surface is unchanged.'))
      change()
    })
    on('reset',()=>{fields.clear();change()})
    for(const e of passages)on(e.id,()=>{
      stopCast();unpin();nav.stop()
      layers.lighting=view.lighting=input('lighting').checked=true
      view.mode='natural';view.projection='orthographic'
      replay=true;setDate(e.utc);fly(e.lon,e.lat,fitZoom(view)+.45);cameraChanged();updateFocus()
      setPanel();readouts();el('play-shadow').focus({preventScroll:true})
    })
    on('close-passage',()=>{
      daySpeed=0;replay=false;interfaceDirty=true;wake()
      el('time').focus({preventScroll:true})
    })
    input('minutes').oninput=()=>{
      const e=passageAt(state.utc)
      if(e)setDate(e.utc+input('minutes').valueAsNumber*60_000)
    }
    on('play-shadow',()=>{
      const e=passageAt(state.utc)
      if(!e)return
      if(daySpeed)daySpeed=0
      else{
        if(state.utc===e.utc||state.utc===e.utc+span)setDate(e.utc-span)
        live=false;daySpeed=2*span/24;playUntil=e.utc+span
      }
      interfaceDirty=true;wake()
    })
    on('now',()=>setDate(Date.now(),true))
    on('clock',()=>{replay=false;live=false;daySpeed=daySpeed?0:3600000;playUntil=Math.min(state.utc+86400000,lightingRange[1]);interfaceDirty=true;wake()})
    input('hours').oninput=()=>setDate(Math.floor(state.utc/86400000)*86400000+input('hours').valueAsNumber*60000)
    input('instant').onchange=()=>setDate(input('instant').valueAsNumber)
    setPanel(panel);updateFocus();readouts()
  }
  navCanvas.addEventListener('pointerdown',e=>{
    if(e.button===0)fields.begin()
    setPanel()
  },{capture:true,signal})
  function keyUp(){
    if(!keyHeld)return
    keyHeld=false;nav.cancel();updateFocus()
  }
  window.addEventListener('keydown',event=>{
    if(modal||event.isComposing)return
    const key=event.key.toLowerCase()
    if(key==='escape'){
      if(casting())stopCast()
      else if(panel)setPanel()
      else if(!state.point&&!el('passage').hidden)el('close-passage').click()
      else unpin()
      return
    }
    if(event.target instanceof HTMLInputElement||event.target instanceof HTMLSelectElement||event.altKey||event.metaKey||event.ctrlKey)return
    if(key==='q'&&!event.repeat){
      keyHeld=true
      updateFocus()
    }else if(key==='/'){event.preventDefault();setPanel();lng.focus()}
    else if(key==='+'||key==='='){nav.zoom(2);wake()}
    else if(key==='-'){nav.zoom(.5);wake()}
    else if(key==='home')resetView()
    else if(key.startsWith('arrow')){
      event.preventDefault()
      const amount=90/2**view.zoom
      const dx=key==='arrowleft'?-amount:key==='arrowright'?amount:0
      const dy=key==='arrowup'?amount:key==='arrowdown'?-amount:0
      fly((view.longitude+dx+540)%360-180,view.latitude+dy,view.zoom)
    }
  },{signal})
  window.addEventListener('keyup',e=>{if(e.key.toLowerCase()==='q')keyUp()},{signal})
  window.addEventListener('blur',keyUp,{signal})
  window.addEventListener('resize',resize,{signal})
  document.addEventListener('visibilitychange',()=>{
    last=0
    if(document.hidden){keyUp();cancelAnimationFrame(raf);raf=0}
    else{if(live)setDate(Date.now(),true);detailChanged()}
  },{signal})
  world.addEventListener('webglcontextlost',()=>{glost=true;change()},{signal})
  world.addEventListener('webglcontextrestored',()=>{glost=false;detailChanged()},{signal})
  const realTime=window.setInterval(()=>{if(live&&!document.hidden&&!modal)setDate(Date.now(),true)},15000)
  window.addEventListener('pagehide',event=>{
    if(event.persisted)return
    active=false;cancelAnimationFrame(raf)
    clearInterval(realTime);clearTimeout(hintTimer);clearTimeout(toastTimer)
    session.abort();uiAbort.abort();nav.dispose();fields.dispose();geography.dispose();details.dispose();display.dispose()
  },{signal})
  resize();bind()
  void loadLight()
  void loadOverview(signal).then(data=>{
    if(active){overview=data;fields.base(forceBed(data));change()}
  }).catch(()=>{
    if(!signal.aborted)toast(t('快速地形预览不可用，继续读取分区数据','Relief preview unavailable. Loading the regional grid.'))
  })
  const link=new URLSearchParams(location.hash.slice(1))
  const deep=readAtlasTarget(link)
  if(deep)void openAtlas(deep)
}
try{start()}catch(error){
  const node=el('loading')
  node.hidden=false;node.classList.add('failed')
  node.textContent='Unable to open Earth · 地球未能载入'
  console.error(error)
}
