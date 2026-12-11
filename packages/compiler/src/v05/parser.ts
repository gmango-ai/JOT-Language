import type {
  AttrNode,
  BlockChild,
  ConfigEntry,
  ConfigNode,
  ConfigSection,
  ElementNode,
  Flavor,
  JotFile,
} from './ast'
import { parseAttrList } from './attributes'
import type { DiagnosticBag, Span } from './diagnostics'
import { parseInline } from './inline'
import { SourceText, isSpace, readString } from './source'

const NAME = /[A-Za-z][\w-]*/y
const VARIANT = /[\w-]+/y
const CLOSER = /^<\s*(?:([A-Za-z][\w-]*)(?:\.([\w-]+))?)?\s*(?:%.*)?$/
const DIRECTIVE_CLOSER = /^<<\s*(?:([A-Za-z][\w-]*))?\s*(?:%.*)?$/

export const KNOWN_DIRECTIVES = ['meta', 'style', 'config', 'document'] as const
export const RESERVED_DIRECTIVES = ['script', 'import', 'export', 'component', 'props'] as const

interface Frame {
  node: ElementNode | null
  children: BlockChild[]
}

export interface ParseOptions {
  /** Parsing `jotl.config.jot`: only `>> config:` is allowed and no document is required (D15). */
  configOnly?: boolean
}

/** Parses a v0.5 `.jot` file into an AST (RULEBOOK §2–§9). Never throws; problems go to `diags`. */
export function parseFile(src: SourceText, diags: DiagnosticBag, options: ParseOptions = {}): JotFile {
  const file = new Parser(src, diags).file(options.configOnly === true)
  if (options.configOnly) {
    for (const d of file.directives) {
      if (d.name !== 'config') {
        diags.error('invalid-config', `\`jotl.config.jot\` may contain only \`>> config:\`, not \`>> ${d.name}\`.`, d.span)
      }
    }
  }
  return file
}

class Parser {
  private i = 0
  private readonly text: string

  constructor(
    private readonly src: SourceText,
    private readonly diags: DiagnosticBag,
  ) {
    this.text = src.text
  }

  // ── top level ────────────────────────────────────────────────────────

  file(configOnly: boolean): JotFile {
    const file: JotFile = { meta: [], styles: [], directives: [] }
    let reportedStray = false
    while (this.i < this.text.length) {
      this.skipSpaces()
      const lineEnd = this.src.lineEnd(this.i)
      const rest = this.text.slice(this.i, lineEnd)
      if (rest.trim() === '') {
        this.i = lineEnd + 1
        continue
      }
      if (rest.startsWith('%{')) {
        this.skipBlockComment()
        continue
      }
      if (rest.startsWith('%')) {
        this.i = lineEnd + 1
        continue
      }
      if (rest.startsWith('>>')) {
        reportedStray = false
        this.directive(file)
        continue
      }
      if (!reportedStray) {
        if (rest.startsWith('<<')) {
          this.diags.error('unexpected-closer', '`<<` has no directive to close.', this.src.span(this.i, this.i + 2))
        } else {
          this.diags.error(
            'unexpected-content',
            'Content must be inside a directive.',
            this.src.span(this.i, lineEnd),
            'Put markup inside `>> document:` … `<<`.',
          )
          reportedStray = true
        }
      }
      this.i = lineEnd + 1
    }
    if (!file.document && !configOnly) {
      this.diags.error('missing-document', 'The file has no `>> document:` directive.', this.src.span(0, 0), 'Add `>> document:` … `<<` around the markup.')
    }
    return file
  }

  private directive(file: JotFile): void {
    const start = this.i
    let j = start + 2
    while (isSpace(this.text[j])) j += 1
    const name = this.match(NAME, j)
    if (!name) {
      this.diags.error('invalid-syntax', 'Expected a directive name after `>>`.', this.src.span(start, start + 2), 'Directives are `meta`, `style`, `config` and `document`.')
      this.i = this.src.lineEnd(start) + 1
      return
    }
    const nameSpan = this.src.span(j, j + name.length)
    file.directives.push({ name, span: nameSpan })
    j += name.length

    const known = (KNOWN_DIRECTIVES as readonly string[]).includes(name)
    if (!known) {
      if ((RESERVED_DIRECTIVES as readonly string[]).includes(name)) {
        this.diags.error('unsupported-directive', `\`>> ${name}\` is not part of JOTL v0.5.`, nameSpan, name === 'script' ? 'Client-side script is not supported; data and actions come from the host app (see RULEBOOK §17).' : 'Imports and components are planned (RULEBOOK §19).')
      } else {
        this.diags.error('unknown-directive', `Unknown directive \`>> ${name}\`.`, nameSpan, 'Directives are `meta`, `style`, `config` and `document`.')
      }
      this.skipUnknownDirective(j)
      return
    }

    while (isSpace(this.text[j])) j += 1
    let attrs: AttrNode[] = []
    if (this.text[j] === '[') {
      const r = parseAttrList(this.src, j, this.text.length, this.diags)
      attrs = r.attrs
      j = r.end
      while (isSpace(this.text[j])) j += 1
    }
    const hasColon = this.text[j] === ':'
    if (hasColon) j += 1
    const span = this.src.span(start, j)

    switch (name) {
      case 'meta': {
        if (hasColon) this.diags.error('invalid-syntax', '`>> meta` takes attributes only.', span, 'Write `>> meta [title="…"]`.')
        this.expectLineEnd(j)
        file.meta.push({ attrs, span })
        return
      }
      case 'style': {
        if (!hasColon) {
          this.expectLineEnd(j)
          file.styles.push({ attrs, span })
          return
        }
        const css = this.styleBody(j)
        const node: JotFile['styles'][number] = { attrs, span }
        if (css !== undefined) node.css = css
        file.styles.push(node)
        return
      }
      case 'config':
      case 'document': {
        if (attrs.length) this.diags.error('unknown-attribute', `\`>> ${name}\` takes no attributes.`, attrs[0]!.span)
        if (!hasColon) this.diags.error('missing-colon', `\`>> ${name}\` needs \`:\`.`, span, `Write \`>> ${name}:\`.`)
        this.expectLineEnd(j)
        const duplicate = name === 'config' ? file.config !== undefined : file.document !== undefined
        if (duplicate) this.diags.error('duplicate-directive', `A file may have only one \`>> ${name}:\`.`, nameSpan)
        if (name === 'config') {
          const cfg = this.configBody(span)
          if (!duplicate) file.config = cfg
        } else {
          const children = this.documentBody(span)
          if (!duplicate) file.document = { children, span }
        }
        return
      }
    }
  }

  /** Consumes a `<<` line that closes `name`; reports a missing or mismatched closer. */
  private directiveCloser(name: string, opener: Span): void {
    if (this.i >= this.text.length) {
      this.diags.error('unclosed-directive', `\`>> ${name}:\` is not closed with \`<<\`.`, opener, `Add \`<< ${name}\` after its content.`)
      return
    }
    this.skipSpaces()
    const lineEnd = this.src.lineEnd(this.i)
    const line = this.text.slice(this.i, lineEnd)
    if (!line.startsWith('<<')) {
      // Another directive started first.
      this.diags.error('unclosed-directive', `\`>> ${name}:\` is not closed with \`<<\`.`, opener, `Add \`<< ${name}\` before the next directive.`)
      return
    }
    const m = DIRECTIVE_CLOSER.exec(line.trimEnd())
    if (!m) {
      this.diags.error('invalid-syntax', `Unexpected text after \`<<\`.`, this.src.span(this.i, lineEnd), `Write \`<<\` or \`<< ${name}\`.`)
    } else if (m[1] && m[1] !== name) {
      this.diags.error('mismatched-closer', `\`<< ${m[1]}\` closes \`>> ${name}:\`.`, this.src.span(this.i, this.i + line.trimEnd().length), `Write \`<< ${name}\`.`)
    }
    this.i = lineEnd + 1
  }

  private skipUnknownDirective(from: number): void {
    let j = from
    const lineEnd = this.src.lineEnd(from)
    // Skip a possible attribute list or name (`>> component Counter [x]:`).
    const colon = this.findColonOnLine(j, lineEnd)
    if (colon < 0) {
      this.i = lineEnd + 1
      return
    }
    j = colon + 1
    while (isSpace(this.text[j])) j += 1
    const rest = this.text.slice(j, lineEnd).trim()
    if (rest.startsWith('{')) {
      const close = this.braceEnd(j)
      this.i = close < 0 ? this.text.length : close + 1
      this.consumeOptionalDirectiveCloser()
      return
    }
    if (rest !== '' && !rest.startsWith('%')) {
      this.i = lineEnd + 1
      return
    }
    // Body until the matching `<<` line, counting nested `>> x:` openers.
    let depth = 0
    let p = lineEnd + 1
    while (p < this.text.length) {
      const le = this.src.lineEnd(p)
      const line = this.text.slice(p, le).trim()
      if (line.startsWith('<<')) {
        if (depth === 0) {
          this.i = le + 1
          return
        }
        depth -= 1
      } else if (line.startsWith('>>') && /:\s*(%.*)?$/.test(line)) depth += 1
      p = le + 1
    }
    this.i = this.text.length
  }

  private findColonOnLine(from: number, lineEnd: number): number {
    let j = from
    while (j < lineEnd) {
      const c = this.text[j]
      if (c === '"' || c === "'") {
        j = readString(this.text, j, lineEnd).end
        continue
      }
      if (c === ':') return j
      if (c === '%') return -1
      j += 1
    }
    return -1
  }

  // ── style and config bodies ─────────────────────────────────────────

  private styleBody(afterColon: number): string | undefined {
    let j = afterColon
    while (j < this.text.length && /\s/.test(this.text[j] as string)) j += 1
    if (this.text[j] === '{') {
      const close = this.braceEnd(j)
      if (close < 0) {
        this.diags.error('unclosed-directive', 'The style body is not closed with `}`.', this.src.span(j))
        this.i = this.text.length
        return undefined
      }
      const css = dedent(this.text.slice(j + 1, close))
      this.i = close + 1
      this.consumeOptionalDirectiveCloser()
      return css
    }
    // Plain body until `<<`.
    this.expectLineEnd(afterColon)
    const start = this.i
    while (this.i < this.text.length) {
      const lineStart = this.i
      this.skipSpaces()
      if (this.text.startsWith('<<', this.i) || this.text.startsWith('>>', this.i)) {
        const css = dedent(this.text.slice(start, lineStart))
        this.directiveCloser('style', this.src.span(afterColon))
        return css
      }
      this.i = this.src.lineEnd(this.i) + 1
    }
    this.diags.error('unclosed-directive', '`>> style:` is not closed with `<<`.', this.src.span(afterColon))
    return dedent(this.text.slice(start))
  }

  /** After a `{…}` body: an optional `<<`/`<< name` on the same or the next non-blank line. */
  private consumeOptionalDirectiveCloser(): void {
    let j = this.i
    while (isSpace(this.text[j])) j += 1
    if (this.text.startsWith('<<', j)) {
      this.i = this.src.lineEnd(j) + 1
      return
    }
    this.expectLineEnd(j)
    let p = this.i
    while (p < this.text.length) {
      const le = this.src.lineEnd(p)
      const line = this.text.slice(p, le).trim()
      if (line === '' || (line.startsWith('%') && !line.startsWith('%{'))) {
        p = le + 1
        continue
      }
      if (DIRECTIVE_CLOSER.test(line)) this.i = le + 1
      return
    }
  }

  private braceEnd(open: number): number {
    let depth = 0
    let j = open
    while (j < this.text.length) {
      const c = this.text[j]
      if (c === '"' || c === "'") {
        const r = readString(this.text, j, this.text.length)
        j = r.end
        continue
      }
      if (c === '{') depth += 1
      else if (c === '}') {
        depth -= 1
        if (depth === 0) return j
      }
      j += 1
    }
    return -1
  }

  /** `>> config:` body: `section { key: value … }` (RULEBOOK §16). */
  private configBody(opener: Span): ConfigNode {
    const sections: ConfigSection[] = []
    const bodyStart = this.i
    // Find the closing `<<` line (or the next directive) first.
    let end = this.text.length
    let p = this.i
    while (p < this.text.length) {
      const le = this.src.lineEnd(p)
      const line = this.text.slice(p, le).trimStart()
      if (line.startsWith('<<') || line.startsWith('>>')) {
        end = p
        break
      }
      p = le + 1
    }

    let j = bodyStart
    const skip = () => {
      while (j < end) {
        const c = this.text[j]
        if (c === ' ' || c === '\t' || c === '\n' || c === ',' || c === ';') j += 1
        else if (c === '%') {
          if (this.text[j + 1] === '{') {
            const close = this.text.indexOf('%}', j + 2)
            j = close < 0 || close > end ? end : close + 2
          } else j = Math.min(this.src.lineEnd(j), end)
        } else break
      }
    }
    while (true) {
      skip()
      if (j >= end) break
      const name = this.match(NAME, j)
      if (!name) {
        const le = Math.min(this.src.lineEnd(j), end)
        this.diags.error('invalid-config', `Unexpected \`${this.text.slice(j, le).trim()}\` in \`>> config:\`.`, this.src.span(j, le), 'Config holds sections such as `breakpoints { tablet: 768px }`.')
        j = le
        continue
      }
      const nameStart = j
      j += name.length
      while (isSpace(this.text[j])) j += 1
      if (this.text[j] !== '{') {
        this.diags.error('invalid-config', `Expected \`{\` after \`${name}\`.`, this.src.span(nameStart, j), `Write \`${name} { … }\`.`)
        j = Math.min(this.src.lineEnd(j), end)
        continue
      }
      j += 1
      const entries: ConfigEntry[] = []
      let closed = false
      while (true) {
        skip()
        if (j >= end) break
        if (this.text[j] === '}') {
          j += 1
          closed = true
          break
        }
        const entryStart = j
        const key = this.match(NAME, j)
        if (!key) {
          const stop = this.configValueEnd(j, end)
          this.diags.error('invalid-config', `Unexpected \`${this.text.slice(j, stop).trim()}\` in \`${name}\`.`, this.src.span(j, Math.max(stop, j + 1)), 'Entries are written `name: value`.')
          j = Math.max(stop, j + 1)
          continue
        }
        j += key.length
        while (isSpace(this.text[j])) j += 1
        if (this.text[j] !== ':') {
          this.diags.error('invalid-config', `Expected \`:\` after \`${key}\`.`, this.src.span(entryStart, j), `Write \`${key}: value\`.`)
          j = this.configValueEnd(j, end)
          continue
        }
        j += 1
        while (isSpace(this.text[j])) j += 1
        const valueStart = j
        const stop = this.configValueEnd(j, end)
        const value = this.text.slice(valueStart, stop).trim()
        entries.push({ key, value, span: this.src.span(entryStart, stop), valueSpan: this.src.span(valueStart, Math.max(stop, valueStart + 1)) })
        j = stop
      }
      if (!closed) this.diags.error('invalid-config', `\`${name} {\` is not closed with \`}\`.`, this.src.span(nameStart, nameStart + name.length))
      sections.push({ name, span: this.src.span(nameStart, nameStart + name.length), entries })
    }
    this.i = end
    this.directiveCloser('config', opener)
    return { sections, span: opener }
  }

  private configValueEnd(from: number, end: number): number {
    let j = from
    while (j < end) {
      const c = this.text[j]
      if (c === '\n' || c === '}' || c === ',' || c === ';' || c === '%') break
      j += 1
    }
    return j
  }

  // ── document body ───────────────────────────────────────────────────

  private documentBody(opener: Span): BlockChild[] {
    const root: Frame = { node: null, children: [] }
    const stack: Frame[] = [root]
    const top = () => stack[stack.length - 1] as Frame

    const closeTop = (at: Span) => {
      if (stack.length === 1) {
        this.diags.error('unexpected-closer', '`<` has no open block to close.', at)
        return
      }
      stack.pop()
    }

    while (this.i < this.text.length) {
      const lineStart = this.i
      this.skipSpaces()
      const lineEnd = this.src.lineEnd(this.i)
      const line = this.text.slice(this.i, lineEnd)
      const trimmed = line.trimEnd()

      if (trimmed === '') {
        top().children.push({ kind: 'blank', span: this.src.span(lineStart, lineEnd) })
        this.i = lineEnd + 1
        continue
      }
      if (line.startsWith('%{')) {
        this.skipBlockComment()
        continue
      }
      if (line.startsWith('%')) {
        this.i = lineEnd + 1
        continue
      }
      if (line.startsWith('<<') || line.startsWith('>>')) {
        // End of the document (or a directive that interrupts it).
        for (let k = stack.length - 1; k > 0; k -= 1) this.reportUnclosed((stack[k] as Frame).node as ElementNode)
        if (line.startsWith('>>')) {
          this.diags.error('unclosed-directive', '`>> document:` is not closed with `<<`.', opener, 'Add `<< document` after the markup.')
          return root.children
        }
        this.directiveCloser('document', opener)
        return root.children
      }
      if (line.startsWith('```')) {
        top().children.push(this.fence(lineStart))
        continue
      }
      if (line.startsWith('!>')) {
        const el = this.opener('void')
        if (el) top().children.push(el)
        continue
      }
      if (line.startsWith('>')) {
        const r = this.blockOpener()
        if (r) {
          top().children.push(r.node)
          if (r.open) stack.push({ node: r.node, children: r.node.children })
        }
        continue
      }
      const cm = CLOSER.exec(trimmed)
      if (cm) {
        const span = this.src.span(this.i, this.i + trimmed.length)
        const name = cm[1]
        if (stack.length === 1) {
          this.diags.error('unexpected-closer', `\`${trimmed.replace(/\s*%.*$/, '')}\` has no open block to close.`, span)
        } else if (!name) {
          stack.pop()
        } else {
          let k = stack.length - 1
          while (k > 0 && (stack[k] as Frame).node?.tag !== name) k -= 1
          if (k === 0) {
            const open = top().node as ElementNode
            this.diags.error('mismatched-closer', `\`< ${name}\` does not match the open \`${describe(open)}\`.`, span, open.tag ? `Write \`< ${open.tag}\`.` : 'Write `<`.')
            stack.pop()
          } else {
            for (let m = stack.length - 1; m > k; m -= 1) this.reportUnclosed((stack[m] as Frame).node as ElementNode)
            const node = (stack[k] as Frame).node as ElementNode
            if (cm[2]) node.closerVariant = { name: cm[2], span }
            stack.length = k
          }
        }
        this.i = lineEnd + 1
        continue
      }
      if (line.startsWith('- ') || trimmed === '-') {
        const contentStart = this.i + 1
        const closer = this.trailingCloser(contentStart, lineEnd)
        const contentEnd = closer >= 0 ? closer : lineEnd
        const content = parseInline(this.src, contentStart, contentEnd, this.diags)
        top().children.push({ kind: 'item', content, span: this.src.span(this.i, contentEnd) })
        if (closer >= 0) {
          this.diags.error('unexpected-closer', 'An item line cannot close its list.', this.src.span(closer), 'Put `<` on its own line, or escape a literal `<` as `\\<`.')
          closeTop(this.src.span(closer))
        }
        this.i = lineEnd + 1
        continue
      }
      if (line.startsWith('~')) {
        this.diags.error('not-yet-supported', 'Control flow (`~`) is not part of JOTL v0.5.', this.src.span(this.i, this.i + trimmed.length), 'Loops and conditions are planned for a later version (RULEBOOK §18).')
        this.i = lineEnd + 1
        continue
      }
      // A text line.
      const closer = this.trailingCloser(this.i, lineEnd)
      const contentEnd = closer >= 0 ? closer : lineEnd
      if (this.text.slice(this.i, contentEnd).trim() !== '') {
        const content = parseInline(this.src, this.i, contentEnd, this.diags)
        top().children.push({ kind: 'textline', content, span: this.src.span(this.i, contentEnd) })
      }
      if (closer >= 0) closeTop(this.src.span(closer))
      this.i = lineEnd + 1
    }
    for (let k = stack.length - 1; k > 0; k -= 1) this.reportUnclosed((stack[k] as Frame).node as ElementNode)
    this.diags.error('unclosed-directive', '`>> document:` is not closed with `<<`.', opener, 'Add `<< document` after the markup.')
    return root.children
  }

  private reportUnclosed(node: ElementNode): void {
    this.diags.error('unclosed-block', `\`${describe(node)}\` is not closed.`, node.span, node.tag ? `Add \`<\` or \`< ${node.tag}\` after its content.` : 'Add `<` after its content.')
  }

  /** `> tag.variant [attrs]: content`; returns whether the block stays open on later lines. */
  private blockOpener(): { node: ElementNode; open: boolean } | null {
    const node = this.opener('block')
    if (!node) return null
    // `this.i` is just after `:` (or where it should have been).
    const lineEnd = this.src.lineEnd(this.i)
    let k = this.i
    while (isSpace(this.text[k])) k += 1
    if (k >= lineEnd || this.text[k] === '%') {
      this.i = lineEnd + 1
      return { node, open: true }
    }
    const closer = this.trailingCloser(k, lineEnd)
    const contentEnd = closer >= 0 ? closer : lineEnd
    const content = this.text.slice(k, contentEnd).trimEnd()
    if (content !== '') {
      if (/^(>>|<<|!>|>)/.test(content)) {
        this.diags.error(
          'structural-in-text',
          'Blocks cannot start on the same line as their parent.',
          this.src.span(k, contentEnd),
          'Put the child on its own line, or escape a literal `>` as `\\>` (D29).',
        )
      } else {
        node.children.push({ kind: 'textline', content: parseInline(this.src, k, contentEnd, this.diags), span: this.src.span(k, contentEnd) })
      }
    }
    this.i = lineEnd + 1
    return { node, open: closer < 0 }
  }

  /**
   * Parses `> tag…` or `!> tag…` up to and including `:` (block) or the end of
   * the attribute list (void). Leaves `this.i` after the colon for blocks and
   * on the next line for voids.
   */
  private opener(flavor: Flavor): ElementNode | null {
    const start = this.i
    const sigilLen = flavor === 'void' ? 2 : 1
    let j = start + sigilLen
    while (isSpace(this.text[j])) j += 1
    let tag: string | null = null
    let tagSpan = this.src.span(start, start + sigilLen)
    if (!(flavor === 'block' && (this.text[j] === '[' || this.text[j] === ':'))) {
      const name = this.match(NAME, j)
      if (!name) {
        const lineEnd = this.src.lineEnd(start)
        this.diags.error(
          'invalid-syntax',
          `Expected a tag name after \`${flavor === 'void' ? '!>' : '>'}\`.`,
          this.src.span(start, lineEnd),
          'Escape a literal `>` at the start of a line as `\\>`.',
        )
        this.i = lineEnd + 1
        return null
      }
      tag = name
      tagSpan = this.src.span(j, j + name.length)
      j += name.length
    }
    const variants: ElementNode['variants'] = []
    while (this.text[j] === '.') {
      const v = this.match(VARIANT, j + 1)
      if (!v) {
        this.diags.error('invalid-syntax', 'Expected a variant name after `.`.', this.src.span(j), `Write \`${tag ?? ''}.name\`.`)
        j += 1
        break
      }
      variants.push({ name: v, span: this.src.span(j + 1, j + 1 + v.length) })
      j += 1 + v.length
    }
    while (isSpace(this.text[j])) j += 1
    let attrs: AttrNode[] = []
    let attrsClosed = true
    if (this.text[j] === '[') {
      const r = parseAttrList(this.src, j, this.text.length, this.diags)
      attrs = r.attrs
      attrsClosed = r.closed
      j = r.end
      while (isSpace(this.text[j])) j += 1
    }
    const node: ElementNode = {
      kind: 'element',
      flavor,
      tag,
      variants,
      attrs,
      children: [],
      content: [],
      span: this.src.span(start, j),
      tagSpan,
    }
    const label = describe(node)
    if (flavor === 'void') {
      if (this.text[j] === ':') {
        this.diags.error('unexpected-content', `Void elements have no content.`, this.src.span(start, this.src.lineEnd(j)), `Write \`!> ${label}\` alone, or \`> ${label}: … <\` if the tag takes content.`)
        this.i = this.src.lineEnd(j) + 1
        return node
      }
      this.expectLineEnd(j)
      return node
    }
    if (this.text[j] === ':') {
      j += 1
      node.span = this.src.span(start, j)
    } else if (attrsClosed) {
      this.diags.error('missing-colon', `\`> ${label}\` needs \`:\` before its content.`, this.src.span(start, j), `Write \`> ${label}: … <\`, or \`> ${label}:\` with the content on the next lines.`)
    }
    this.i = j
    return node
  }

  /** Offset of a trailing closer `<` (whitespace before it; only a comment after it), or -1 (D21). */
  private trailingCloser(from: number, lineEnd: number): number {
    for (let p = from; p < lineEnd; p += 1) {
      const c = this.text[p]
      if (c === '\\') {
        p += 1
        continue
      }
      if (c !== '<') continue
      if (p !== from && !/\s/.test(this.text[p - 1] as string)) continue
      const next = this.text[p + 1]
      if (next === '/' || next === '<') continue
      if (/^\s*(%.*)?$/.test(this.text.slice(p + 1, lineEnd))) return p
    }
    return -1
  }

  private fence(lineStart: number): BlockChild {
    const indent = this.i - lineStart
    const openEnd = this.src.lineEnd(this.i)
    const info = this.text.slice(this.i + 3, openEnd).trim()
    const span = this.src.span(this.i, openEnd)
    if (info !== '' && !/^[\w+#.-]+$/.test(info)) {
      this.diags.error('invalid-syntax', `\`${info}\` is not a language name.`, span, 'Write ```` ```js ```` or ```` ``` ```` with nothing after it.')
    }
    const lines: string[] = []
    let p = openEnd + 1
    let closed = false
    while (p <= this.text.length) {
      const le = this.src.lineEnd(p)
      const line = this.text.slice(p, le)
      if (line.trim() === '```') {
        closed = true
        p = le + 1
        break
      }
      let strip = 0
      while (strip < indent && isSpace(line[strip])) strip += 1
      lines.push(line.slice(strip))
      if (le >= this.text.length) {
        p = le + 1
        break
      }
      p = le + 1
    }
    if (!closed) {
      this.diags.error('unclosed-fence', 'The fenced code block is not closed with ```` ``` ````.', span, 'Add ```` ``` ```` on its own line after the code.')
      // Recover: end the code at the first line indented less than the fence, or at a directive
      // closer, so the rest of the document is still parsed.
      let q = openEnd + 1
      let kept = 0
      while (q < this.text.length) {
        const le = this.src.lineEnd(q)
        const line = this.text.slice(q, le)
        const lineIndent = line.length - line.trimStart().length
        if ((line.trim() !== '' && lineIndent < indent) || /^\s*<<(\s+[\w-]+)?\s*(%.*)?$/.test(line)) break
        kept += 1
        q = le + 1
      }
      if (q < this.text.length) {
        lines.length = kept
        p = q
      }
    }
    this.i = Math.min(p, this.text.length)
    const node: BlockChild = { kind: 'codeblock', code: lines.join('\n'), span }
    if (info) node.lang = info
    return node
  }

  // ── helpers ─────────────────────────────────────────────────────────

  private skipSpaces(): void {
    while (isSpace(this.text[this.i])) this.i += 1
  }

  private match(re: RegExp, at: number): string | null {
    re.lastIndex = at
    const m = re.exec(this.text)
    return m && m.index === at ? m[0] : null
  }

  /** Requires the rest of the line from `from` to be blank or a comment; moves to the next line. */
  private expectLineEnd(from: number): void {
    const lineEnd = this.src.lineEnd(from)
    const rest = this.text.slice(from, lineEnd).trim()
    if (rest !== '' && !rest.startsWith('%')) {
      const at = from + this.text.slice(from, lineEnd).indexOf(rest)
      this.diags.error('unexpected-content', `Unexpected \`${rest}\`.`, this.src.span(at, lineEnd), 'Nothing but a comment may follow here.')
    }
    if (rest.startsWith('%{')) {
      this.i = from + this.text.slice(from, lineEnd).indexOf('%{')
      this.skipBlockComment()
      return
    }
    this.i = lineEnd + 1
  }

  private skipBlockComment(): void {
    const start = this.i
    const close = this.text.indexOf('%}', start + 2)
    if (close < 0) {
      this.diags.error('unclosed-comment', 'The block comment is not closed with `%}`.', this.src.span(start, start + 2))
      this.i = this.text.length
      return
    }
    this.i = close + 2
    const lineEnd = this.src.lineEnd(this.i)
    if (this.text.slice(this.i, lineEnd).trim() === '') this.i = lineEnd + 1
  }
}

function describe(node: ElementNode): string {
  const tag = node.tag ?? '[…]'
  const v = node.variants[0]
  return v ? `${tag}.${v.name}` : tag
}

function dedent(s: string): string {
  const lines = s.replace(/^\n/, '').replace(/\s+$/, '').split('\n')
  const indents = lines.filter((l) => l.trim() !== '').map((l) => /^[ \t]*/.exec(l)?.[0].length ?? 0)
  const min = indents.length ? Math.min(...indents) : 0
  return lines.map((l) => l.slice(min)).join('\n')
}
