// Exercise the actual Pages build, including its module worker, on a secure origin.
// node tools/check-earth.mjs [--live] [--remote] [--quick] [--canvas] [--swift] [--eclipse] [--water]
import {chromium} from '../../orbcraft/node_modules/playwright/index.mjs'
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {resolve,sep,extname} from 'node:path'
import assert from 'node:assert/strict'
const opt=flag=>process.argv.includes('--'+flag)
const root=resolve('.'),folder=resolve('.local','earth-check',new Date().toISOString().replace(/[.:]/g,'-')+'-'+process.pid)
await mkdir(folder,{recursive:true})
console.log(folder)
const site='https://worldoforbcraft.github.io/'
const browser=await chromium.launch({headless:true,args:opt('canvas')?['--disable-webgl']:opt('swift')?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:['--enable-gpu','--use-angle=d3d11','--ignore-gpu-blocklist']})
const report=[]
try{
 for(const mobile of (opt('remote')?[false]:[false,true])){
  const context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:900},
    locale:mobile?'zh-CN':'en-US',hasTouch:mobile,isMobile:mobile,deviceScaleFactor:1,acceptDownloads:true})
  const name=mobile?'mobile':'desktop'
  const run={name,errors:[],checks:[],external:[],files:[],timing:{},requests:[]};report.push(run)
  const page=await context.newPage()
  page.setDefaultTimeout(18000)
  const start=Date.now()
  page.on('requestfinished',req=>{
    if(!req.url().startsWith(site))return
    const {responseStart,responseEnd}=req.timing()
    run.requests.push({file:req.url().slice(site.length),headers:Math.round(responseStart),finished:Math.round(responseEnd)})
  })
  page.on('pageerror',e=>{console.log(e.stack);run.errors.push(String(e))})
  page.on('console',msg=>{if(['warning','error'].includes(msg.type()))console.log(msg.type(),msg.text().slice(0,280));if(msg.type()==='error')run.errors.push(msg.text())})
  page.on('request',req=>{const url=req.url();if(url.startsWith(site))run.files.push(url.slice(site.length));else if(/^https?:/.test(url))run.external.push(url)})
  if(!opt('live'))await context.route(site+'**',async route=>{
    const path=decodeURIComponent(new URL(route.request().url()).pathname.slice(1))||'index.html'
    const file=resolve(path)
    if(!file.startsWith(root+sep))return route.abort()
    const contentType=({'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.jpg':'image/jpeg','.json':'application/json','.geojson':'application/geo+json','.png':'image/png','.gz':'application/gzip'})[extname(file)]??'application/octet-stream'
    try{await route.fulfill({contentType,body:await readFile(file)})}catch{await route.fulfill({status:404,body:path}).catch(()=>{})}
  })
  const shot=async id=>page.screenshot({path:folder+'/'+name+'-'+id+'.png',animations:'disabled'})
  const check=(ok,msg)=>{assert.ok(ok,msg);console.log('ok',name,msg);run.checks.push(msg)}
  const click=selector=>page.locator(selector).first().click()
  try{
    await page.goto(site+(opt('remote')?'#lon=7.65&lat=45.98&z=11.6':opt('eclipse')?'#event=total-2024':''))
    await page.locator('.modes').waitFor({state:opt('eclipse')?'attached':'visible'})
    await page.locator('#loading').waitFor({state:'hidden'})
    run.timing.interactive=Date.now()-start
    // The first globe is interactive while high-resolution layers stream from Pages.
    await page.waitForFunction(()=>!document.querySelector('#quality')?.classList.contains('loading'),null,{timeout:opt('live')?60000:18000})
    run.timing.refined=Date.now()-start
    console.log('time to interaction and refinement (ms)',name,run.timing)
    await page.waitForTimeout(500)
    await shot('start')
    if(!mobile&&opt('cover')){
      const [still]=await Promise.all([page.waitForEvent('download'),click('#download')])
      await still.saveAs(resolve(folder,'earth.png'))
      check((await readFile(resolve(folder,'earth.png'))).length>55000,'clean Earth image')
    }
    check(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth),'no horizontal overflow')
    check(!run.external.length,'only local assets by default')
    check(!run.files.some(f=>f.includes('paleo/')),'no ancient frames before opening')
    if(opt('water')){
      const {checkWater}=await import('./water-flow.mjs')
      await checkWater({page,check,click,shot,mobile,run,canvas:opt('canvas')})
      continue
    }
    if(opt('eclipse')){
      const {checkEclipse}=await import('./eclipse-flow.mjs')
      await checkEclipse({page,check,click,shot,mobile,run,canvas:opt('canvas')})
      continue
    }
    if(opt('quick'))continue
    const runChecks=await import('./earth-flow.mjs')
    await runChecks.exercise({page,check,click,shot,context,mobile,run,folder,remote:opt('remote'),canvas:opt('canvas')})
  }catch(error){
    await shot('failure').catch(()=>{})
    console.log((await page.locator('body').innerText()).slice(0,660));throw error
  }finally{
    await context.close()
    await writeFile(folder+'/checks.json',JSON.stringify(report,null,2))
    if(run.errors.length)throw new Error(run.errors.slice(0,3).join('\n'))
  }
 }
}finally{await browser.close()}
