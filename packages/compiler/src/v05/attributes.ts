import type { AttrNode, Literal } from './ast'
import type { DiagnosticBag } from './diagnostics'
import { classifyToken } from './literals'
import { SourceText, findMatching, isSpace, isWs, readString } from './source'

export interface AttrListResult {
  attrs: AttrNode[]
  /** Offset just after `]`, or `limit` when the list is not closed. */
  end: number
  closed: boolean
}

const KEY = /[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*/y
const BREAKPOINT = /[\w-]+/y

/**
 * Parses `[ … ]` starting at `start` (which holds `[`). The list may span
 * lines unless `limit` stops it earlier (inline elements pass the line end).
 * RULEBOOK §12.1–§12.5, D17 (comments), D26 (strings).
 */
export function parseAttrList(src: SourceText, start: number, limit: number, diags: DiagnosticBag): AttrListResult {
  const text = src.text
  const attrs: AttrNode[] = []
  let i = start + 1

  while (true) {
    i = skipWsAndComments(src, i, limit, diags)
    if (i >= limit) {
      diags.error(
        'unclosed-attributes',
        'The attribute list is not closed with `]`.',
        src.span(start),
        'Add `]` after the last attribute.',
      )
      return { attrs, end: limit, closed: false }
    }
    if (text[i] === ']') return { attrs, end: i + 1, closed: true }

    const entryStart = i

    if (text[i] === '^') {
      const end = scanToken(text, i, limit)
      const raw = text.slice(i, end)
      diags.error(
        'legacy-syntax',
        `\`${raw}\` does not name the attribute it overrides.`,
        src.span(i, end),
        'v0.5 overrides name their attribute: write `cols=1 cols^768px=2`, not `cols=1 ^(768px)=2`.',
      )
      i = end
      continue
    }

    KEY.lastIndex = i
    const km = KEY.exec(text)
    if (!km || km.index !== i) {
      const end = Math.max(scanToken(text, i, limit), i + 1)
      diags.error(
        'invalid-syntax',
        `Unexpected \`${text.slice(i, end)}\` in the attribute list.`,
        src.span(i, end),
        'Attributes are written `key=value` or `key`, separated by spaces.',
      )
      i = end
      continue
    }
    const key = km[0]
    const keySpan = src.span(i, i + key.length)
    i += key.length

    let breakpoint: AttrNode['breakpoint']
    let legacyOverride = false
    if (text[i] === '^') {
      if (text[i + 1] === '(') {
        const close = findMatching(text, i + 1, limit)
        const end = close < 0 ? scanToken(text, i, limit) : close + 1
        const inner = close < 0 ? text.slice(i + 2, end) : text.slice(i + 2, close)
        diags.error(
          'legacy-syntax',
          'Parenthesised breakpoints are v0.4 syntax.',
          src.span(i, end),
          `Write \`${key}^${inner.trim() || '768px'}=…\` or use a named breakpoint such as \`${key}^tablet=…\`.`,
        )
        legacyOverride = true
        i = end
      } else {
        BREAKPOINT.lastIndex = i + 1
        const bm = BREAKPOINT.exec(text)
        if (!bm || bm.index !== i + 1) {
          diags.error('invalid-syntax', 'Expected a breakpoint name or pixel width after `^`.', src.span(i), `Write \`${key}^tablet=…\` or \`${key}^768px=…\`.`)
          i += 1
          legacyOverride = true
        } else {
          breakpoint = { raw: bm[0], span: src.span(i + 1, i + 1 + bm[0].length) }
          i += 1 + bm[0].length
        }
      }
    }

    // `key = value` with spaces: report, then read the value anyway.
    let j = i
    while (isSpace(text[j])) j += 1
    if (j > i && text[j] === '=') {
      diags.error('invalid-syntax', 'Spaces are not allowed around `=` in attributes.', src.span(i, j + 1), `Write \`${key}=…\`.`)
      i = j
    }

    let value: Literal
    let valueStart = i
    if (text[i] === '=') {
      i += 1
      let k = i
      while (isSpace(text[k])) k += 1
      if (k > i && k < limit && text[k] !== ']' && text[k] !== '\n') {
        diags.error('invalid-syntax', 'Spaces are not allowed around `=` in attributes.', src.span(i - 1, k), `Write \`${key}=…\`.`)
        i = k
      }
      valueStart = i
      const c = text[i]
      if (c === '"' || c === "'") {
        const r = readString(text, i, limit)
        if (!r.closed) {
          diags.error('unclosed-string', 'The string is not closed.', src.span(i), `Add the closing ${c}.`)
          return { attrs, end: limit, closed: false }
        }
        value = { type: 'string', value: r.value }
        i = r.end
      } else if (i >= limit || isWs(c) || c === ']') {
        diags.error('invalid-value', `\`${key}=\` has no value.`, src.span(entryStart, i), `Write \`${key}=value\`, or \`${key}\` alone for true.`)
        value = { type: 'invalid', raw: '', reason: 'missing value' }
      } else {
        const end = scanToken(text, i, limit)
        const raw = text.slice(i, end)
        value = classifyToken(raw)
        if (value.type === 'invalid') {
          diags.error('invalid-value', `\`${raw}\` is not a valid value. ${value.reason}`, src.span(i, end), `Quote text values: ${key}="${raw.replace(/"/g, '\\"')}".`)
        }
        i = end
      }
    } else {
      if (breakpoint) {
        diags.error('invalid-value', `The override \`${key}^${breakpoint.raw}\` needs a value.`, src.span(entryStart, i), `Write \`${key}^${breakpoint.raw}=value\`.`)
      }
      value = { type: 'boolean', value: true, implicit: true }
    }

    // Anything glued to the value (`a="x"b`) is a syntax error.
    if (i < limit && !isWs(text[i]) && text[i] !== ']' && text[i] !== '%') {
      const end = scanToken(text, i, limit)
      diags.error('invalid-syntax', `Unexpected \`${text.slice(i, end)}\` after \`${key}\`.`, src.span(i, end), 'Separate attributes with spaces.')
      i = end
    }

    if (legacyOverride) continue
    const dot = key.indexOf('.')
    const attr: AttrNode = {
      key,
      name: dot < 0 ? key : key.slice(dot + 1),
      value,
      span: src.span(entryStart, i),
      keySpan,
      valueSpan: src.span(valueStart, Math.max(i, valueStart + 1)),
    }
    if (dot >= 0) attr.ns = key.slice(0, dot)
    if (breakpoint) attr.breakpoint = breakpoint
    attrs.push(attr)
  }
}

function skipWsAndComments(src: SourceText, from: number, limit: number, diags: DiagnosticBag): number {
  const text = src.text
  let i = from
  while (i < limit) {
    const c = text[i]
    if (isWs(c)) {
      i += 1
      continue
    }
    if (c === '%') {
      if (text[i + 1] === '{') {
        const close = text.indexOf('%}', i + 2)
        if (close < 0 || close + 2 > limit) {
          diags.error('unclosed-comment', 'The block comment is not closed with `%}`.', src.span(i, i + 2))
          return limit
        }
        i = close + 2
        continue
      }
      i = Math.min(src.lineEnd(i), limit)
      continue
    }
    break
  }
  return i
}

/** End of an unquoted token: whitespace or `]` at depth 0; brackets and strings inside `(…)`/`{…}` are skipped. */
export function scanToken(text: string, start: number, limit: number): number {
  let i = start
  let depth = 0
  while (i < limit) {
    const c = text[i]
    if (depth === 0 && (isWs(c) || c === ']')) break
    if (depth > 0 && (c === '"' || c === "'")) {
      const r = readString(text, i, limit)
      i = r.end
      continue
    }
    if (c === '(' || c === '{') depth += 1
    else if ((c === ')' || c === '}') && depth > 0) depth -= 1
    i += 1
  }
  return i
}
