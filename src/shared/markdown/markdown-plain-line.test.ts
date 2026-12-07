import { describe, expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

describe('markdownPlainLine', () => {
  it('keeps code spans opened by a longer backtick run as written', () => {
    expect(markdownPlainLine('Use ``a`b`` here')).toBe('Use a`b here')
    expect(markdownPlainLine('Run ``rm *.log *.tmp`` now')).toBe('Run rm *.log *.tmp now')
    expect(markdownPlainLine('Quote `` `x` `` inline')).toBe('Quote `x` inline')
  })

  it('still strips marks around single-backtick spans', () => {
    expect(markdownPlainLine('- **Run** `pnpm *test*` _now_')).toBe('Run pnpm *test* now')
    expect(markdownPlainLine('an unclosed `` run')).toBe('an unclosed `` run')
  })
})
