import { describe, expect, it } from 'vitest'
import { hasSpeaker, speakerColor, speakerKey, speakerLabel } from '../../app/utils/speakers'

describe('speaker labels on screen', () => {
  it('shows a registered person by name', () => {
    const line = { speaker: null, speakerName: 'john' }
    expect(hasSpeaker(line)).toBe(true)
    expect(speakerLabel(line)).toBe('john')
    expect(speakerKey(line)).toBe('n:john')
  })

  it('numbers unknown voices from 1', () => {
    expect(speakerLabel({ speaker: 0 })).toBe('Speaker 1')
    expect(speakerLabel({ speaker: 2, speakerName: null })).toBe('Speaker 3')
    expect(speakerKey({ speaker: 2 })).toBe('s:2')
  })

  it('shows nothing when the voice could not be told', () => {
    const line = { speaker: null, speakerName: null }
    expect(hasSpeaker(line)).toBe(false)
    expect(speakerLabel(line)).toBe('')
    expect(speakerColor(line)).toBe('border-transparent')
  })

  it('never confuses a name with a number', () => {
    expect(speakerKey({ speaker: null, speakerName: '0' })).not.toBe(speakerKey({ speaker: 0 }))
  })

  it('gives each voice a steady colour', () => {
    expect(speakerColor({ speaker: null, speakerName: 'john' })).toBe(speakerColor({ speaker: null, speakerName: 'john' }))
    expect(speakerColor({ speaker: 1 })).toBe(speakerColor({ speaker: 7 })) // six colours, reused in turn
    expect(speakerColor({ speaker: 0 })).not.toBe(speakerColor({ speaker: 1 }))
    expect(speakerColor({ speaker: null, speakerName: 'john' })).toMatch(/^border-/)
  })
})
