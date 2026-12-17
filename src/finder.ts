import type {City, createGeography} from './geography'
import {coords,readCoordinates,type Position} from './viewState'
import type {Lang} from './chrome'

export function finder(geography:ReturnType<typeof createGeography>,lang:Lang,
    choose:(p:Position,city?:City)=>void,signal:AbortSignal){
  const root=document.querySelector<HTMLElement>('#finder')!
  const input=root.querySelector<HTMLInputElement>('#search')!
  const results=root.querySelector<HTMLElement>('#results')!
  let token=0,index=0
  const visible=()=>Array.from(results.querySelectorAll('button'))
  function close(){
    ++token
    input.blur();root.classList.remove('open');results.hidden=true
    input.setAttribute('aria-expanded','false')
  }
  function focus(){
    root.classList.add('open')
    input.focus();input.select()
  }
  function update(){
    visible().forEach((button,i)=>button.dataset.focus=String(i===index))
    visible()[index]?.scrollIntoView({block:'nearest'})
  }
  async function search(){
    const query=input.value.trim(),key=++token
    const point=readCoordinates(query)
    if(query&&!point)await geography.load()
    if(key!==token||signal.aborted||document.activeElement!==input)return
    const cities=point?[]:geography.search(query,8)
    results.replaceChildren()
    const add=(p:Position,name:string,meta:string,city?:City)=>{
      const button=document.createElement('button'),detail=document.createElement('small')
      button.textContent=name;detail.textContent=meta;button.append(detail)
      button.onclick=()=>{close();input.value='';choose(p,city)}
      results.append(button)
    }
    if(point)add(point,coords(point.lon,point.lat,4),lang==='zh'?'定位':'Go')
    for(const city of cities)add(city,lang==='zh'?city.zh||city.name:city.name,city.country,city)
    if(!results.childElementCount){
      const message=document.createElement('p')
      message.textContent=query?(lang==='zh'?'没有匹配的城市。也可输入纬度、经度。':'No matching city. Try latitude, longitude.')
        :(lang==='zh'?'输入城市或纬度、经度，如 37.9, 23.7':'City or latitude, longitude, e.g. 37.9, 23.7')
      results.append(message)
    }
    results.hidden=false;index=0;update()
    input.setAttribute('aria-expanded','true')
  }
  document.addEventListener('pointerdown',e=>{if(!root.contains(e.target as Node))close()},{signal,capture:true})
  root.addEventListener('focusout',e=>{if(e.relatedTarget&&!root.contains(e.relatedTarget as Node))close()},{signal})
  root.querySelector<HTMLElement>('#show-search')!.onclick=focus
  input.onfocus=()=>{root.classList.add('open');void search()}
  input.oninput=()=>void search()
  input.onkeydown=e=>{
    if(e.isComposing)return
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();return}
    const buttons=visible()
    if(!buttons.length)return
    if(e.key==='Enter'){e.preventDefault();buttons[index]?.click()}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault()
      index=(index+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;update()
    }
  }
  return {focus,close}
}
