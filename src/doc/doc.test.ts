import { compressToEncodedURIComponent } from 'lz-string'
import { describe, expect, it } from 'vitest'
import { ALL_DIRECTIONS } from '../core/directions'
import { generate } from '../core/generator'
import { normalizeWord } from '../core/normalize'
import { DEFAULT_STYLE, GRID_MAX, defaultGenSettings } from '../state/settings'
import { createDoc, docHash, parseDoc, puzzleId, sanitizeSettings, DocError, type PuzzleDoc } from './puzzleDoc'
import { decodeDoc, docFromHash, encodeDoc, shareUrl } from './share'

function makeDoc(clueMode = false, n = 15, size = 15): PuzzleDoc {
  const words = 'Astronaut Comet Galaxy Nebula Orbit Planet Rocket Saturn Jupiter Meteor Black Hole Crater Eclipse Gravity Lunar Pulsar Quasar Venus Mars Earth'
    .split(' ')
    .slice(0, n)
    .map((w, i) => ({ id: `id${i}`, display: w, token: normalizeWord(w).token, source: 'curated' as const, clue: `A clue for word number ${i}` }))
  const settings = { ...defaultGenSettings(), words, rows: size, cols: size, directions: [...ALL_DIRECTIONS], seed: 'share' }
  const res = generate({ ...settings, words, overlap: 'allow', filler: 'frequency', density: 0.5 })
  if (!res.ok) throw new Error('generation failed')
  return createDoc({ grid: res.grid, placements: res.placements, style: { ...DEFAULT_STYLE, clueMode, title: 'Space!' }, settings })
}

describe('share links', () => {
  it('round-trips a puzzle exactly', () => {
    const doc = makeDoc()
    const back = decodeDoc(encodeDoc(doc))
    expect(back.grid).toBe(doc.grid)
    expect(back.rows).toBe(doc.rows)
    expect(back.placements.map((p) => [p.token, p.display, p.r, p.c, p.dir, p.source])).toEqual(
      doc.placements.map((p) => [p.token, p.display, p.r, p.c, p.dir, p.source]),
    )
    expect(back.style.title).toBe('Space!')
    expect(back.settings.directions).toEqual(doc.settings.directions)
    expect(back.settings.words.map((w) => w.token)).toEqual(doc.placements.map((p) => p.token))
    expect(docHash(back)).toBe(docHash(doc))
  })

  it('keeps clues', () => {
    for (const clueMode of [false, true]) {
      const back = decodeDoc(encodeDoc(makeDoc(clueMode)))
      expect(back.placements.every((p) => p.clue?.startsWith('A clue'))).toBe(true)
      expect(back.settings.words.every((w) => w.clue)).toBe(true)
    }
  })

  it('keeps typical links short', () => {
    expect(shareUrl(makeDoc(false, 15, 15), 'https://example.org/').length).toBeLessThan(1500)
    expect(shareUrl(makeDoc(false, 20, 20), 'https://example.org/').length).toBeLessThan(2000)
  })

  it('reads docs from a location hash', () => {
    const doc = makeDoc()
    expect(docFromHash(`#p=${encodeDoc(doc)}`)?.grid).toBe(doc.grid)
    expect(docFromHash('#other')).toBeNull()
  })

  it('rejects damaged or hostile input', () => {
    expect(() => decodeDoc('not-a-link')).toThrow(DocError)
    expect(() => decodeDoc(compressToEncodedURIComponent('{"v":99}'))).toThrow(/version/)
    const doc = makeDoc()
    const p0 = doc.placements[0]
    const at = p0.r * doc.cols + p0.c
    const flipped = doc.grid[at] === 'Z' ? 'Y' : 'Z'
    const tampered = { ...doc, grid: doc.grid.slice(0, at) + flipped + doc.grid.slice(at + 1) }
    expect(() => parseDoc(tampered)).toThrow(/doesn't match/)
    expect(() => parseDoc({ ...doc, rows: 500 })).toThrow(DocError)
    expect(() => parseDoc({ ...doc, grid: '<script>' })).toThrow(DocError)
    expect(() => parseDoc({ ...doc, placements: [{ ...doc.placements[0], r: 999 }] })).toThrow(DocError)
  })

  it('sanitizes style and settings from untrusted docs', () => {
    const doc = makeDoc()
    const evil = parseDoc({
      ...doc,
      style: { ...doc.style, titleColor: 'red;background:url(x)', title: 'x'.repeat(500), titleFont: 'comic' },
      settings: { ...doc.settings, rows: 9999, directions: ['E', 'UP'] },
    })
    expect(evil.style.titleColor).toBe(DEFAULT_STYLE.titleColor)
    expect(evil.style.title.length).toBeLessThanOrEqual(120)
    expect(evil.style.titleFont).toBe('fredoka')
    expect(evil.settings.rows).toBeLessThanOrEqual(GRID_MAX)
    expect(evil.settings.directions).toEqual(['E'])
  })

  it('round-trips and sanitizes auto-title provenance', () => {
    const doc = makeDoc()
    const autoTitle = 'Space Word Search'
    expect(decodeDoc(encodeDoc({ ...doc, style: { ...doc.style, autoTitle } })).style.autoTitle).toBe(autoTitle)

    expect(parseDoc({ ...doc, style: { ...doc.style, autoTitle: 'x'.repeat(500) } }).style.autoTitle).toHaveLength(120)
    expect(parseDoc({ ...doc, style: { ...doc.style, autoTitle: 42 } }).style).not.toHaveProperty('autoTitle')
    expect(parseDoc({ ...doc, style: { ...doc.style, autoTitle: '   ' } }).style).not.toHaveProperty('autoTitle')
  })

  it('deterministically repairs duplicate word IDs and keeps placements aligned', () => {
    const words = [
      { id: 'dup', display: 'Cat', token: 'CAT', source: 'custom' as const },
      { id: 'dup', display: 'Catalog', token: 'CATALOG', source: 'custom' as const },
      { id: 'dup', display: 'Dog', token: 'DOG', source: 'custom' as const },
    ]
    const settings = { ...defaultGenSettings(), words, rows: 10, cols: 10, directions: ['E', 'S'] as const, allowNested: ['CAT'], seed: 'dup-id' }
    const res = generate({ ...settings, directions: [...settings.directions], words: words.map((w, i) => ({ ...w, id: `tmp${i}` })), overlap: 'allow', filler: 'frequency', density: 0.5 })
    if (!res.ok) throw new Error('generation failed')
    const rawDoc = {
      ...createDoc({ grid: res.grid, placements: res.placements, style: DEFAULT_STYLE, settings: { ...settings, directions: [...settings.directions] } }),
      placements: res.placements.map((p) => ({ ...p, wordId: 'dup', ...(p.nestedIn ? { nestedIn: 'dup' } : {}) })),
      settings: { ...settings, directions: [...settings.directions], words },
    }

    const parsedA = parseDoc(rawDoc)
    const parsedB = parseDoc(rawDoc)
    expect(parsedA.settings.words.map((w) => w.id)).toEqual(['dup', 'dup-2', 'dup-3'])
    expect(sanitizeSettings(rawDoc.settings).words.map((w) => w.id)).toEqual(parsedA.settings.words.map((w) => w.id))
    expect(parsedB.settings.words.map((w) => w.id)).toEqual(parsedA.settings.words.map((w) => w.id))

    const cat = parsedA.placements.find((p) => p.token === 'CAT')!
    const catalog = parsedA.placements.find((p) => p.token === 'CATALOG')!
    const dog = parsedA.placements.find((p) => p.token === 'DOG')!
    expect(cat.wordId).toBe('dup')
    expect(catalog.wordId).toBe('dup-2')
    expect(dog.wordId).toBe('dup-3')
    expect(cat.nestedIn).toBe(catalog.wordId)
  })
})

describe('legacy auto-fill puzzles', () => {
  it('folds auto-filled words into the word list without changing the grid', () => {
    const doc = makeDoc()
    const [first, ...rest] = doc.placements
    const legacy = {
      ...doc,
      placements: [first, ...rest.map((p) => ({ ...p, fromPool: true }))],
      settings: { ...doc.settings, words: doc.settings.words.filter((w) => w.token === first.token), autoFill: true, themes: [{ kind: 'curated', id: 'outer-space' }] },
    }
    const parsed = parseDoc(legacy)
    expect(parsed.grid).toBe(doc.grid)
    expect(parsed.placements.every((p) => !p.fromPool)).toBe(true)
    expect(parsed.settings.words.map((w) => w.token).sort()).toEqual(doc.placements.map((p) => p.token).sort())
    expect(parsed.settings).not.toHaveProperty('autoFill')
    expect(puzzleId(parsed)).toBe(puzzleId(doc))
  })
})

describe('puzzleId', () => {
  it('is a short, vowel-free fingerprint of the finished grid', () => {
    const doc = makeDoc()
    const id = puzzleId(doc)
    expect(id).toMatch(/^[bcdfghjkmnpqrstvwxz2-9]{6}$/)
    expect(puzzleId(structuredClone(doc))).toBe(id)
  })

  it('ignores clue, title, and style edits so the answer key still matches', () => {
    const doc = makeDoc()
    const edited = { ...doc, style: { ...doc.style, title: 'Renamed', titleColor: '#000000' }, placements: doc.placements.map((p) => ({ ...p, clue: 'New clue' })) }
    expect(puzzleId(edited)).toBe(puzzleId(doc))
  })

  it('changes when the grid or answers change, even with the same seed', () => {
    const doc = makeDoc()
    expect(makeDoc(false, 12).seed).toBe(doc.seed)
    expect(puzzleId(makeDoc(false, 12))).not.toBe(puzzleId(doc))
    const moved = { ...doc, placements: doc.placements.slice(1) }
    expect(puzzleId(moved)).not.toBe(puzzleId(doc))
  })
})
