// Single playback channel for non-overlapping dialogue or effects.
function cueBank1071(context, output, load) {
  let pending, active, generation = 0

  function stop() {
    generation++
    if (!active) return
    const source = active
    active = null
    source.onended = null
    source.stop()
    source.disconnect()
  }

  async function play(start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start)
      throw new RangeError('Expected a positive cue interval in seconds')
    stop()
    const ticket = generation
    pending ??= Promise.resolve().then(load).catch(error => {
      pending = null
      throw error
    })
    let buffer
    try {
      buffer = await pending
    } catch (error) {
      if (ticket !== generation) return false
      throw error
    }
    if (ticket !== generation) return false
    if (end > buffer.duration) throw new RangeError('Cue exceeds recording')
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(output)
    source.onended = () => {
      if (active !== source) return
      active = null
      source.disconnect()
    }
    try {
      source.start(0, start, end - start)
      active = source
    } catch (error) {
      source.disconnect()
      throw error
    }
    return true
  }
  return Object.freeze({play, stop})
}
if (typeof module !== 'undefined' && module.exports) module.exports = cueBank1071
