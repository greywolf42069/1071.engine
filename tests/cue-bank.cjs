const assert = require('node:assert/strict')
const bank = require('../cue-bank.js')
const sources = [], bus = {}
const ctx = {createBufferSource() {
  const source = {
    connect(out) { assert.equal(out, bus) },
    start(...args) { this.args = args },
    stop() { this.stopped = true },
    disconnect() { this.disconnected = true }
  }
  sources.push(source)
  return source
}}
async function test() {
  let loads = 0
  const channel = bank(ctx, bus, () => { loads++; return {duration: 3} })
  const first = channel.play(0, 1)
  const next = channel.play(1, 3)
  assert.deepEqual(await Promise.all([first, next]), [false, true])
  assert.equal(loads, 1)
  assert.equal(sources.length, 1)
  assert.deepEqual(sources[0].args, [0, 1, 2])
  const stale = sources[0].onended
  await channel.play(0, 1)
  assert(sources[0].stopped && sources[0].disconnected)
  stale()
  sources[1].onended()
  assert(sources[1].disconnected)
  const late = channel.play(0, 1)
  channel.stop()
  channel.stop()
  assert.equal(await late, false)
  for (const args of [[-1,1],[0,4],[0,0],[NaN,1],[0,Infinity]])
    await assert.rejects(channel.play(...args), RangeError)
  assert.equal(sources.length, 2)
  let fail = true
  const retry = bank(ctx, bus, () => {
    if (fail) throw Error('decode')
    return {duration: 1}
  })
  await assert.rejects(retry.play(0,1), /decode/)
  fail = false
  assert(await retry.play(0,1))
  retry.stop()
  console.log('Cue playback, replacement, cancellation, bounds and retry passed')
}
test().catch(e => { console.error(e); process.exitCode = 1 })
