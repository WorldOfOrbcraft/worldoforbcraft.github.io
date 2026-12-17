// Bundle the two entries together, so an atlas worker and the page reuse all their
// common modules. Only files written by an earlier build in app/ are candidates for cleanup.
import {bundleNotices} from '../../orbcraft/tools/packs/bundle-notices.mjs'
import {readdir, unlink} from 'node:fs/promises'
const outdir='app'
const result=await Bun.build({
  entrypoints:['./src/main.ts','./src/atlas-worker.ts'],
  outdir, metafile:true, target:'browser', format:'esm', splitting:true, minify:true,
  // Resolve the same package once, including imports from the sibling source tree.
  plugins:[{name:'one-copy',setup(builder){
    builder.onResolve({filter:/^(d3-geo|geotiff)$/},({path})=>({path:Bun.resolveSync(path,process.cwd())}))
  }}],
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  naming:{entry:'[name].[ext]',chunk:'part-[hash].[ext]',asset:'[name]-[hash].[ext]'},
})
if(!result.success)throw new AggregateError(result.logs,'Earth bundle failed')
await Bun.write('.local/build.json', JSON.stringify(result.metafile))
await Bun.write('app/NOTICES.txt',bundleNotices(result.metafile))
const keep=new Set(result.outputs.map(o=>o.path.split(/[\\/]/).at(-1)))
for(const file of await readdir(outdir)){
  if(/^part-[a-z0-9_-]+\.js$/i.test(file)&&!keep.has(file))await unlink(outdir+'/'+file)
}
console.log(keep.size+' modules, '+result.outputs.reduce((n,o)=>n+o.size,0)+' bytes including optional readers and atlas')
