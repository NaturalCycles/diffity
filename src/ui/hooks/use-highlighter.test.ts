import { describe, it, expect } from 'vitest'
import { readableColor } from './use-highlighter.js'

describe('the colours of highlighted code', () => {
  it('should darken the light theme’s orange and red and lighten the dark theme’s comment grey, and keep the rest', () => {
    expect(readableColor('#E36209', 'light')).toBe('#B04A00')
    expect(readableColor('#e36209', 'light')).toBe('#B04A00')
    expect(readableColor('#D73A49', 'light')).toBe('#B31D28')
    expect(readableColor('#6A737D', 'dark')).toBe('#8B949E')
    expect(readableColor('#6A737D', 'light')).toBe('#6A737D')
    expect(readableColor('#24292E', 'light')).toBe('#24292E')
    expect(readableColor(undefined, 'dark')).toBeUndefined()
  })
})
