import { describe, expect, it } from 'vitest'
import { addWatcher, isLive, kickWatcher, publish, removeWatcher, setLive, watcherIds } from '../../server/utils/live'

function watcher(userId: number) {
  const got: any[] = []
  let closed = false
  return {
    got,
    get closed() { return closed },
    handle: { userId, send: (data: string) => { got.push(JSON.parse(data)) }, close: () => { closed = true } }
  }
}
const final = (text: string) => JSON.stringify({ type: 'final', text })
/** A finished line as a watcher receives it: numbered. */
const line = (text: string) => ({ type: 'final', text, seq: expect.any(Number) })
const interim = (text: string) => JSON.stringify({ type: 'interim', text })

// Each test uses its own owner id, because the hub is shared module state.
describe('live sharing hub', () => {
  it('tells a watcher whether the owner is captioning, then passes captions on', () => {
    const owner = 101
    const w = watcher(1)
    addWatcher(owner, 'a', w.handle)
    expect(w.got).toEqual([{ type: 'live', on: false }])
    expect(isLive(owner)).toBe(false)

    setLive(owner, true)
    publish(owner, interim('Hel'), false)
    publish(owner, final('Hello.'), true)
    expect(isLive(owner)).toBe(true)
    expect(w.got.slice(1)).toEqual([{ type: 'live', on: true }, { type: 'interim', text: 'Hel' }, line('Hello.')])

    setLive(owner, false)
    expect(w.got.at(-1)).toEqual({ type: 'live', on: false })
    removeWatcher(owner, 'a')
  })

  it('gives a late joiner the recent finished lines, not the half-finished one', () => {
    const owner = 102
    setLive(owner, true)
    publish(owner, final('One.'), true)
    publish(owner, interim('Tw'), false)
    const late = watcher(2)
    addWatcher(owner, 'late', late.handle)
    expect(late.got).toEqual([{ type: 'live', on: true }, line('One.')])
    removeWatcher(owner, 'late')
    setLive(owner, false)
  })

  it('numbers finished lines, so a watcher who comes back can tell which ones it has had', () => {
    const owner = 107
    setLive(owner, true)
    const first = watcher(9)
    addWatcher(owner, 'first', first.handle)
    publish(owner, final('One.'), true)
    publish(owner, interim('Tw'), false)
    publish(owner, JSON.stringify({ type: 'final', text: '' }), false) // "forget the half-finished words": not a line
    publish(owner, final('Two.'), true)
    const [one, two] = first.got.filter(m => m.type === 'final' && m.text)
    expect(two.seq).toBeGreaterThan(one.seq)
    expect(first.got.filter(m => m !== one && m !== two).every(m => m.seq === undefined)).toBe(true)

    // The connection drops and returns: the same lines come again with the same numbers.
    removeWatcher(owner, 'first')
    const back = watcher(9)
    addWatcher(owner, 'back', back.handle)
    expect(back.got.slice(1)).toEqual([one, two])
    publish(owner, final('Three.'), true)
    expect(back.got.at(-1).seq).toBeGreaterThan(two.seq)
    removeWatcher(owner, 'back')
    setLive(owner, false)
  })

  it('keeps only the last 40 lines and forgets them when the owner stops', () => {
    const owner = 103
    setLive(owner, true)
    for (let i = 1; i <= 45; i++) publish(owner, final(`Line ${i}.`), true)
    const a = watcher(3)
    addWatcher(owner, 'a', a.handle)
    expect(a.got).toHaveLength(41)
    expect(a.got[1]).toEqual(line('Line 6.'))
    removeWatcher(owner, 'a')

    setLive(owner, false)
    setLive(owner, true)
    const b = watcher(3)
    addWatcher(owner, 'b', b.handle)
    expect(b.got).toEqual([{ type: 'live', on: true }])
    removeWatcher(owner, 'b')
    setLive(owner, false)
  })

  it('stays live until the last of the owner\'s devices stops', () => {
    const owner = 104
    const w = watcher(4)
    addWatcher(owner, 'a', w.handle)
    setLive(owner, true)
    setLive(owner, true)
    setLive(owner, false)
    expect(isLive(owner)).toBe(true)
    setLive(owner, false)
    expect(isLive(owner)).toBe(false)
    expect(w.got.filter(m => m.type === 'live')).toEqual([{ type: 'live', on: false }, { type: 'live', on: true }, { type: 'live', on: false }])
    removeWatcher(owner, 'a')
  })

  it('disconnects only the person who was removed', () => {
    const owner = 105
    const dad = watcher(5)
    const dadTablet = watcher(5)
    const mum = watcher(6)
    addWatcher(owner, 'dad-phone', dad.handle)
    addWatcher(owner, 'dad-tablet', dadTablet.handle)
    addWatcher(owner, 'mum', mum.handle)
    expect(watcherIds(owner).sort()).toEqual([5, 6])

    kickWatcher(owner, 5)
    expect([dad.closed, dadTablet.closed, mum.closed]).toEqual([true, true, false])
    expect(watcherIds(owner)).toEqual([6])

    setLive(owner, true)
    publish(owner, final('Still here.'), true)
    expect(mum.got.at(-1)).toEqual(line('Still here.'))
    expect(dad.got.at(-1)).toEqual({ type: 'live', on: false })
    removeWatcher(owner, 'mum')
    setLive(owner, false)
  })

  it('keeps going when one watcher\'s connection throws', () => {
    const owner = 106
    const ok = watcher(8)
    let calls = 0
    addWatcher(owner, 'broken', { userId: 7, send: () => { if (calls++) throw new Error('socket gone') }, close: () => {} })
    addWatcher(owner, 'ok', ok.handle)
    setLive(owner, true)
    expect(() => publish(owner, final('Hello.'), true)).not.toThrow()
    expect(ok.got.at(-1)).toEqual(line('Hello.'))
    removeWatcher(owner, 'broken')
    removeWatcher(owner, 'ok')
    setLive(owner, false)
  })

  it('publishes nothing for someone nobody is watching and who is not live', () => {
    expect(() => publish(999, final('Nobody.'), true)).not.toThrow()
    expect(isLive(999)).toBe(false)
    expect(watcherIds(999)).toEqual([])
  })
})
