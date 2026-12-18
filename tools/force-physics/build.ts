import {browserOptions} from '../browser'

const result = await Bun.build({
  entrypoints: [process.argv.includes('--channel') ? 'tools/force-physics/channel.ts' : 'tools/force-physics/harness.ts'],
  ...browserOptions, target: 'browser', format: 'esm',
})
if (!result.success || result.outputs.length !== 1) throw new AggregateError(result.logs, 'Earth fixture build failed')
await Bun.write(Bun.stdout, result.outputs[0])
