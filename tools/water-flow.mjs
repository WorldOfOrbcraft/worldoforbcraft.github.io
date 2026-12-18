// Runs in the normal Earth-page harness. No extra scripts in the application.
export async function checkWater({page,check,click,shot,run,canvas}){
  const width=()=>page.locator('#earth').evaluate(c=>Number(c.dataset.waterWidth))
  const requests=()=>run.files.filter(x=>x.includes('water-')&&x.includes('.u8.gz'))
  const ready=()=>page.waitForFunction(()=>Number(document.querySelector('#earth')?.dataset.waterWidth)>=2048 &&
    !document.querySelector('#quality').classList.contains('loading'),null,{timeout:60000})
  await ready()
  const initial=await width()
  check(initial>=2048,'the first globe gets a verified static water layer')
  check(requests()[0]==='assets/surface/water-2048.u8.gz','first mask fits the software renderer')
  if(!canvas)await page.waitForFunction(()=>!!document.querySelector('#earth').getContext('webgl2'),null,{timeout:45000})
  for(let i=0;i<6;i++){await click('#plus');await page.waitForTimeout(380)}
  await ready()
  if(!canvas)await page.waitForFunction(()=>Number(document.querySelector('#earth').dataset.waterWidth)>=4096,null,{timeout:45000})
  const close=await width()
  check(canvas?close===2048:close>=4096,'close-up water follows device capacity')
  await shot('water-close')
  if(!canvas){
    const supported=await page.evaluate(()=>{
      const original=document.querySelector('#earth'), gl=original.getContext('webgl2')
      const sim=gl.getExtension('WEBGL_lose_context')
      if(!sim)return false
      window.recoverSurface=()=>sim.restoreContext()
      window.isOriginalSurface=()=>original===document.querySelector('#earth')
      sim.loseContext()
      return true
    })
    check(supported,'driver offers controlled context loss')
    await page.waitForFunction(()=>!window.isOriginalSurface() && !!document.querySelector('#earth').getContext('2d'))
    await ready()
    check((await width())===2048,'without input the fallback stays at its own water budget')
    await shot('water-lost')
    await page.evaluate(()=>window.recoverSurface())
    await page.waitForFunction(expected=>window.isOriginalSurface() &&
      +document.querySelector('#earth').dataset.waterWidth===expected,close,{timeout:60000})
    await ready()
    check((await width())===close,'the original context recovers its water texture')
    await shot('water-restored')
  }
  check(requests().length===new Set(requests()).size,'water files loaded once across zoom and recovery')
  check(!run.external.length,'no external mask downloads')
  console.log('coverage',JSON.stringify({initial,close,requests:requests()}))
}
