/** The test fixture must resolve dependencies like the published map. */
export const browserOptions: Pick<Bun.BuildConfig, 'plugins' | 'define'> = {
  // Resolve the same package once, including imports from the sibling source tree.
  plugins:[{name:'one-copy',setup(builder){
    builder.onResolve({filter:/^(d3-geo|geotiff)$/},({path})=>({path:Bun.resolveSync(path,process.cwd())}))
  }}],
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
}
