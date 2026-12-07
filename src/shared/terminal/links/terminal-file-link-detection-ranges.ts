import { parseExplicitFileLinkTarget } from '../../file-links/explicit-file-link-target'
import type { ParsedTerminalFileLink } from './terminal-links'

const LEADING_TRIM_CHARS = new Set(['(', '[', '{', '"', "'"])
const TRAILING_TRIM_CHARS = new Set([')', ']', '}', '"', "'", ',', ';', '.', ':'])

export const ROOTED_PATH_START_PATTERN = /^(?:~[\\/]|[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/])/

export type DetectedTerminalFileLinkRange = {
  startIndex: number
  endIndex: number
  text: string
}

export function hasPathSeparator(text: string): boolean {
  return text.includes('/') || text.includes('\\')
}

// Why: an unmatched `)` closes a wrapper around the path, so anything after it is prose.
export function readParenthesizedTerminalPathRange(
  value: string,
  startIndex: number
): DetectedTerminalFileLinkRange | null {
  let depth = 0
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '(') {
      depth++
    } else if (value[index] === ')') {
      if (depth === 0) {
        const range = trimTerminalPathBoundaryPunctuation(value.slice(0, index), startIndex)
        return range && hasPathSeparator(range.text) ? range : null
      }
      depth--
    }
  }
  return null
}

export function trimTerminalPathBoundaryPunctuation(
  value: string,
  startIndex: number
): DetectedTerminalFileLinkRange | null {
  let start = 0
  let end = value.length
  while (start < end && LEADING_TRIM_CHARS.has(value[start])) {
    start += 1
  }
  while (end > start && TRAILING_TRIM_CHARS.has(value[end - 1])) {
    end -= 1
  }
  if (start >= end) {
    return null
  }
  return {
    text: value.slice(start, end),
    startIndex: startIndex + start,
    endIndex: startIndex + end
  }
}

// Why: Korean, Japanese and Chinese glue a particle onto the path (`src/a.ts를`); cut where the ASCII name ends.
export function trimGluedNonAsciiProse(
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  let end = range.text.length
  while (end > 0 && range.text.charCodeAt(end - 1) > 0x7f) {
    end -= 1
  }
  if (end === range.text.length || !/[A-Za-z0-9]/.test(range.text[end - 1] ?? '')) {
    return null
  }
  return {
    text: range.text.slice(0, end),
    startIndex: range.startIndex,
    endIndex: range.startIndex + end
  }
}

const LEADING_CJK_PROSE_PATTERN =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\u30fb\u30fc\uff00-\uffef]+/u

// Why: CJK prose can also be glued before a path (`在src/a.ts`). Only CJK is cut, so `Übungen/` stays whole.
export function trimLeadingGluedCjkProse(
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  const start = LEADING_CJK_PROSE_PATTERN.exec(range.text)?.[0].length ?? 0
  // A separator after the run means it names a folder (`文档/a.md`); cutting there would guess a root path.
  if (start === 0 || !/[A-Za-z0-9._]/.test(range.text[start] ?? '')) {
    return null
  }
  return {
    text: range.text.slice(start),
    startIndex: range.startIndex + start,
    endIndex: range.endIndex
  }
}

export function* detectTerminalFileLinkRanges(
  lineText: string,
  regex: RegExp
): Generator<DetectedTerminalFileLinkRange> {
  for (const match of lineText.matchAll(regex)) {
    const rawStart = match.index ?? 0
    const trimmed = trimTerminalPathBoundaryPunctuation(match[0], rawStart)
    if (trimmed) {
      yield trimmed
    }
  }
}

export function mergeTerminalFileLinkRanges(ranges: [number, number][]): [number, number][] {
  if (ranges.length <= 1) {
    return ranges
  }
  const sorted = ranges.slice().sort((left, right) => left[0] - right[0] || left[1] - right[1])
  const merged: [number, number][] = []
  for (const range of sorted) {
    // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
    const last: [number, number] | undefined = merged[merged.length - 1]
    if (!last || range[0] > last[1]) {
      merged.push([range[0], range[1]])
      continue
    }
    last[1] = Math.max(last[1], range[1])
  }
  return merged
}

export function terminalFileLinkRangesOverlap(
  range: DetectedTerminalFileLinkRange,
  claimedRanges: readonly [number, number][]
): boolean {
  // Generated lines can contain thousands of file-like tokens; keep overlap lookup logarithmic.
  let low = 0
  let high = claimedRanges.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (claimedRanges[mid][0] < range.endIndex) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  const previous = claimedRanges[low - 1]
  return previous !== undefined && previous[1] > range.startIndex
}

export function toParsedTerminalFileLink(
  range: DetectedTerminalFileLinkRange
): ParsedTerminalFileLink | null {
  const parsed = parseExplicitFileLinkTarget(range.text)
  if (!parsed) {
    return null
  }
  return {
    pathText: parsed.pathText,
    line: parsed.line,
    column: parsed.column,
    startIndex: range.startIndex,
    endIndex: range.endIndex,
    displayText: range.text
  }
}

// Why: tsc without a TTY and MSBuild/dotnet print `path(line,col): error`; `(` is a path character (route groups), so the body stops at `(line`.
const PARENTHESIZED_LOCATION_PATTERN = /^(.*\.[\p{L}\p{N}]+)\((\d+)(\))?$/u
const PARENTHESIZED_COLUMN_PATTERN = /,(\d+)\)/y

export function readParenthesizedLocationLink(
  lineText: string,
  rawStart: number,
  matchText: string
): ParsedTerminalFileLink | null {
  const match = PARENTHESIZED_LOCATION_PATTERN.exec(matchText)
  if (!match) {
    return null
  }
  let endIndex = rawStart + matchText.length
  let column: number | null = null
  if (!match[3]) {
    PARENTHESIZED_COLUMN_PATTERN.lastIndex = endIndex
    const rest = PARENTHESIZED_COLUMN_PATTERN.exec(lineText)
    if (!rest) {
      return null
    }
    column = Number(rest[1]) || null
    endIndex += rest[0].length
  }
  const pathRange = trimTerminalPathBoundaryPunctuation(match[1], rawStart)
  const parsed = pathRange ? parseExplicitFileLinkTarget(pathRange.text) : null
  if (!pathRange || !parsed || parsed.line !== null) {
    return null
  }
  const line = Number(match[2]) || null
  return {
    pathText: parsed.pathText,
    line,
    column: line === null ? null : column,
    startIndex: pathRange.startIndex,
    endIndex,
    displayText: lineText.slice(pathRange.startIndex, endIndex)
  }
}
