// A web preview of JOTL IR (spec/IR.md) for the console. The Flutter app is the
// reference renderer; this mirrors its layout rules closely enough to see what
// the voice model built without a device. Every value from the IR is set as
// text, never parsed as markup.

const SPACE = { none: 0, xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 }
const FLOW_GAP = 16
const CARD_PAD = 16
const MIN_FLOW_ITEM = 160
const ALIGN = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch' }
const JUSTIFY = { start: 'flex-start', center: 'center', end: 'flex-end', between: 'space-between', around: 'space-around', evenly: 'space-evenly' }
const SEMANTIC = new Set(['section', 'article', 'aside', 'header', 'footer', 'main', 'nav'])
// Same names as the Flutter renderer's icon table, drawn with Material Symbols.
const ICONS = {
  add: 'add', 'arrow-left': 'arrow_back', 'arrow-right': 'arrow_forward', bag: 'shopping_bag', bell: 'notifications', calendar: 'calendar_today',
  cart: 'shopping_cart', check: 'check', 'chevron-down': 'expand_more', 'chevron-left': 'chevron_left', 'chevron-right': 'chevron_right',
  'chevron-up': 'expand_less', close: 'close', delete: 'delete', download: 'download', edit: 'edit', error: 'error', eye: 'visibility',
  filter: 'filter_list', gift: 'card_giftcard', heart: 'favorite', home: 'home', info: 'info', leaf: 'eco', location: 'place', lock: 'lock',
  mail: 'mail', menu: 'menu', minus: 'remove', pause: 'pause', phone: 'phone', play: 'play_arrow', plus: 'add', refresh: 'refresh',
  search: 'search', settings: 'settings', share: 'share', sort: 'sort', star: 'star', 'star-outline': 'star', tag: 'local_offer',
  trash: 'delete', truck: 'local_shipping', upload: 'upload', user: 'person', warning: 'warning',
}

const px = (v, fallback = 0) => (typeof v === 'number' ? v : typeof v === 'string' && v in SPACE ? SPACE[v] : fallback)

/** Renders an IR document into a fresh element, at a given viewport width. */
export function renderIR(ir, { width, onAction }) {
  const value = (node, key) => {
    let v = node.attrs?.[key]
    for (const o of node.responsive?.[key] ?? []) if (width >= o.min) v = o.value
    return v
  }
  const el = (tag, cls) => {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    return e
  }
  const press = (target, action) => {
    if (!action) return
    target.classList.add('jp-pressable')
    target.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      onAction(action)
    })
  }

  function column(e, node, { gap = 0, pad = 0 } = {}) {
    e.style.display = 'flex'
    e.style.flexDirection = 'column'
    e.style.gap = `${px(value(node, 'gap'), gap)}px`
    const p = px(value(node, 'pad'), pad)
    if (p) e.style.padding = `${p}px`
    const align = value(node, 'align')
    e.style.alignItems = ALIGN[align] ?? 'stretch'
  }

  function inline(parent, spans = []) {
    for (const span of spans) {
      if (typeof span === 'string') parent.append(span)
      else if (span && span.tag) parent.append(inlineNode(span))
      else if (span && 'ref' in span) parent.append(`${span.sigil}${span.ref}`)
      else if (span && 'expr' in span) parent.append(`{${span.expr}}`)
      else if (span && 'action' in span) parent.append(`@${span.action}`)
    }
    return parent
  }

  function icon(node) {
    const name = node.attrs?.name
    const e = el('span', 'jp-icon')
    e.textContent = ICONS[name] ?? 'help'
    e.title = name ?? ''
    e.setAttribute('aria-hidden', 'true')
    const size = value(node, 'size')
    if (size) e.style.fontSize = `${typeof size === 'number' ? size : { sm: 18, md: 24, lg: 32 }[size] ?? 24}px`
    return e
  }

  function avatar(node) {
    const e = el('span', 'jp-avatar')
    const name = String(node.attrs?.name ?? '')
    e.textContent = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?'
    e.title = name
    return e
  }

  function inlineNode(node) {
    switch (node.tag) {
      case 'strong':
      case 'em':
      case 'code':
        return inline(el(node.tag), node.content)
      case 'span':
        return inline(el('span'), node.content)
      case 'link': {
        const a = inline(el('a', 'jp-link'), node.content)
        a.href = '#'
        press(a, linkAction(node.attrs?.url))
        return a
      }
      case 'badge':
        return inline(el('span', `jp-badge jp-${node.variant ?? 'neutral'}`), node.content)
      case 'time':
        return inline(el('time'), node.content)
      case 'break':
        return el('br')
      case 'icon':
        return icon(node)
      case 'avatar':
        return avatar(node)
      default:
        return inline(el('span'), node.content)
    }
  }

  function linkAction(url) {
    if (typeof url !== 'string') return null
    return url.startsWith('/') && !url.startsWith('//') ? { action: 'navigate', args: [url] } : { action: 'open', args: [url] }
  }

  function field(node) {
    const a = node.attrs ?? {}
    const type = a.type ?? 'text'
    const label = el('label', `jp-field jp-field-${type}`)
    const caption = el('span', 'jp-field-label')
    caption.textContent = a.label ?? a.name ?? ''
    let input
    if (type === 'textarea') {
      input = el('textarea')
      input.rows = a.rows ?? 3
    } else if (type === 'select') {
      input = el('select')
      for (const option of a.options ?? []) {
        const o = el('option')
        o.textContent = option
        input.append(o)
      }
    } else if (type === 'radio' && Array.isArray(a.options)) {
      input = el('span', 'jp-radios')
      for (const option of a.options) {
        const row = el('label', 'jp-radio')
        const r = el('input')
        r.type = 'radio'
        r.name = a.name ?? 'radio'
        row.append(r, option)
        input.append(row)
      }
    } else {
      input = el('input')
      input.type = type
      if (a.step !== undefined) input.step = a.step
      if (a.min !== undefined) input.min = a.min
      if (a.max !== undefined) input.max = a.max
    }
    if (a.placeholder !== undefined && 'placeholder' in input) input.placeholder = a.placeholder
    if (a.value !== undefined && 'value' in input && type !== 'checkbox') input.value = a.value
    if (type === 'checkbox' && a.value === true) input.checked = true
    if (a.disabled) input.disabled = true
    if (a.readonly && 'readOnly' in input) input.readOnly = true
    if (type === 'checkbox') label.append(input, caption)
    else label.append(caption, input)
    if (a.help) {
      const help = el('small', 'jp-help')
      help.textContent = a.help
      label.append(help)
    }
    return label
  }

  function track(t) {
    if (!t || typeof t !== 'object') return '1fr'
    if (t.kind === 'fixed') return t.size !== undefined ? `${t.size}px` : `minmax(${t.min ?? 0}px, ${t.max}px)`
    if (t.kind === 'flex') return t.min !== undefined || t.max !== undefined ? `minmax(${t.min ?? 0}px, ${t.factor ?? 1}fr)` : `minmax(0, ${t.factor ?? 1}fr)`
    if (t.kind === 'auto') return t.max !== undefined ? `fit-content(${t.max}px)` : 'auto'
    return '1fr'
  }

  function fill(e, f) {
    if (!f) return
    if (f.mode === 'viewport') e.style.minHeight = '100%'
    else if (f.mode === 'parent') e.style.height = '100%'
    else if (f.mode === 'fixed') e.style.height = `${f.size}px`
    else if (f.mode === 'range') Object.assign(e.style, { minHeight: `${f.min}px`, maxHeight: `${f.max}px` })
    else if (f.mode === 'max') e.style.maxHeight = `${f.max}px`
  }

  function grid(node) {
    const e = el('div', `jp-grid jp-grid-${node.variant}`)
    e.style.display = 'grid'
    const gap = px(value(node, 'gap'), FLOW_GAP)
    e.style.rowGap = `${px(value(node, 'gap-row'), gap)}px`
    e.style.columnGap = `${px(value(node, 'gap-col'), gap)}px`
    const pad = px(value(node, 'pad'))
    if (pad) e.style.padding = `${pad}px`
    fill(e, value(node, 'fill'))
    const cols = value(node, 'cols')
    if (node.variant === 'flow') {
      const colGap = px(value(node, 'gap-col'), gap)
      if (cols?.mode === 'fit') {
        const max = cols.max ? `${cols.max}px` : '1fr'
        e.style.gridTemplateColumns = `repeat(${cols.max ? 'auto-fill' : 'auto-fit'}, minmax(${cols.min}px, ${max}))`
        if (cols.maxCount) e.style.gridTemplateColumns = `repeat(auto-fit, minmax(max(${cols.min}px, calc((100% - ${(cols.maxCount - 1) * colGap}px) / ${cols.maxCount})), 1fr))`
      } else {
        const count = cols?.max ?? 1
        const min = cols?.min ?? MIN_FLOW_ITEM
        e.style.gridTemplateColumns = `repeat(auto-fit, minmax(max(${min}px, calc((100% - ${(count - 1) * colGap}px) / ${count})), 1fr))`
      }
      const rows = value(node, 'rows')
      if (rows?.mode === 'fixed') e.style.gridAutoRows = `${rows.size}px`
    } else {
      e.style.gridTemplateColumns = (Array.isArray(cols) && cols.length ? cols : [{ kind: 'flex', factor: 1 }]).map(track).join(' ')
      const rows = value(node, 'rows')
      if (Array.isArray(rows)) e.style.gridTemplateRows = rows.map(track).join(' ')
      const areas = value(node, 'areas')
      if (Array.isArray(areas)) e.style.gridTemplateAreas = areas.map((row) => `"${row.map((c) => c ?? '.').join(' ')}"`).join(' ')
    }
    const colCount = node.variant === 'flow' ? Infinity : Array.isArray(cols) ? cols.length : 1
    for (const child of node.children ?? []) {
      const c = render(child)
      const span = value(child, 'span')
      if (span === 'full') c.style.gridColumn = '1 / -1'
      else if (typeof span === 'number') c.style.gridColumn = `span ${Math.min(span, colCount)}`
      const col = value(child, 'col')
      if (col) c.style.gridColumn = `${Math.min(col.start, colCount)} / ${Math.min(col.end, colCount) + 1}`
      const row = value(child, 'row')
      if (row) c.style.gridRow = `${row.start} / ${row.end + 1}`
      const area = value(child, 'area')
      if (area) c.style.gridArea = area
      e.append(c)
    }
    return e
  }

  function place(e, position) {
    const [v, h] = { 'top-left': ['start', 'start'], top: ['start', 'center'], 'top-right': ['start', 'end'], left: ['center', 'start'], center: ['center', 'center'], right: ['center', 'end'], 'bottom-left': ['end', 'start'], bottom: ['end', 'center'], 'bottom-right': ['end', 'end'], fill: ['stretch', 'stretch'] }[position] ?? ['start', 'start']
    e.style.alignSelf = v
    e.style.justifySelf = h
  }

  function stack(node) {
    const e = el('div', 'jp-stack')
    e.style.display = 'grid'
    const pad = px(value(node, 'pad'))
    for (const child of node.children ?? []) {
      const c = render(child)
      c.style.gridArea = '1 / 1'
      const pin = value(child, 'pin')
      place(c, pin ?? value(node, 'align') ?? 'top-left')
      if (pin && pin !== 'fill' && pad) c.style.margin = `${pad}px`
      e.append(c)
    }
    return e
  }

  function carousel(node) {
    const e = el('div', `jp-carousel jp-carousel-${node.variant ?? 'free'}`)
    e.style.gap = `${px(value(node, 'gap'), node.variant === 'slideshow' ? 0 : FLOW_GAP)}px`
    const itemWidth = value(node, 'item-width')
    for (const child of node.children ?? []) {
      const c = render(child)
      c.classList.add('jp-carousel-item')
      if (node.variant === 'slideshow') c.style.flex = '0 0 100%'
      else if (itemWidth) c.style.flex = `0 0 ${itemWidth}px`
      e.append(c)
    }
    return e
  }

  function table(node) {
    const wrap = el('div', 'jp-table-wrap')
    const t = el('table', 'jp-table')
    for (const row of node.children ?? []) {
      const tr = el('tr')
      for (const item of row.children ?? []) tr.append(inline(el(row.tag === 'headers' ? 'th' : 'td'), item.content))
      if (row.tag === 'headers') {
        const thead = el('thead')
        thead.append(tr)
        t.append(thead)
      } else {
        let tbody = t.querySelector('tbody')
        if (!tbody) t.append((tbody = el('tbody')))
        tbody.append(tr)
      }
    }
    wrap.append(t)
    return wrap
  }

  function items(tag, node, cls) {
    const list = el(tag, cls)
    for (const item of node.children ?? []) list.append(inline(el('li'), item.content))
    const gap = value(node, 'gap')
    if (gap !== undefined) list.style.gap = `${px(gap)}px`
    return list
  }

  function render(node) {
    let e
    const t = node.tag
    if (SEMANTIC.has(t)) {
      e = el(t, `jp-${t}`)
      column(e, node, { gap: FLOW_GAP })
    } else if (t === 'bare') {
      e = el('div', 'jp-bare')
      column(e, node)
    } else if (t === 'card') {
      e = el('div', `jp-card jp-card-${node.variant ?? 'elevated'}`)
      column(e, node, { gap: FLOW_GAP, pad: CARD_PAD })
    } else if (t === 'form') {
      e = el('form', 'jp-form')
      column(e, node, { gap: FLOW_GAP })
      e.addEventListener('submit', (event) => event.preventDefault())
      if (node.on?.submit) e.addEventListener('submit', () => onAction(node.on.submit))
    } else if (t === 'link') {
      e = el('a', 'jp-block-link')
      e.href = '#'
      column(e, node)
      press(e, linkAction(node.attrs?.url))
    } else if (t === 'flex') {
      e = el('div', 'jp-flex')
      e.style.display = 'flex'
      const dir = value(node, 'dir') ?? 'col'
      e.style.flexDirection = dir === 'row' ? 'row' : 'column'
      e.style.gap = `${px(value(node, 'gap'))}px`
      e.style.justifyContent = JUSTIFY[value(node, 'justify')] ?? 'flex-start'
      e.style.alignItems = ALIGN[value(node, 'align')] ?? 'stretch'
      if (value(node, 'wrap')) e.style.flexWrap = 'wrap'
      const pad = px(value(node, 'pad'))
      if (pad) e.style.padding = `${pad}px`
      for (const child of node.children ?? []) {
        const c = render(child)
        const grow = value(child, 'grow')
        if (grow) c.style.flex = `${grow} 1 0`
        e.append(c)
      }
      press(e, node.on?.press)
      return e
    } else if (t === 'grid') {
      e = grid(node)
      press(e, node.on?.press)
      return e
    } else if (t === 'stack') {
      e = stack(node)
      press(e, node.on?.press)
      return e
    } else if (t === 'carousel') {
      e = carousel(node)
      return e
    } else if (t === 'heading') {
      e = inline(el(`h${node.variant ?? 1}`, 'jp-heading'), node.content)
    } else if (t === 'text') {
      e = inline(el('p', `jp-text jp-text-${node.variant ?? 'body'}`), node.content)
    } else if (t === 'brand') {
      e = inline(el('div', 'jp-brand'), node.content)
    } else if (t === 'button') {
      e = inline(el('button', `jp-button jp-${node.variant ?? 'secondary'} jp-size-${value(node, 'size') ?? 'md'}`), node.content)
      e.type = 'button'
      if (value(node, 'disabled')) e.disabled = true
    } else if (t === 'list') {
      e = items(node.variant === 'number' ? 'ol' : 'ul', node, `jp-list jp-list-${node.variant ?? 'bullet'}`)
    } else if (t === 'links') {
      e = items('ul', node, 'jp-links')
    } else if (t === 'table') {
      e = table(node)
    } else if (t === 'field') {
      e = field(node)
    } else if (t === 'image') {
      e = el('div', 'jp-image')
      e.textContent = node.attrs?.alt ?? 'Image'
      const ratio = value(node, 'ratio')
      e.style.aspectRatio = String(ratio ?? 16 / 9)
      if (node.attrs?.width) e.style.width = `${node.attrs.width}px`
      if (node.attrs?.height) e.style.height = `${node.attrs.height}px`
    } else if (t === 'icon') {
      e = el('div')
      e.append(icon(node))
    } else if (t === 'avatar') {
      e = el('div')
      e.append(avatar(node))
    } else if (t === 'divider') {
      e = el('hr', 'jp-divider')
    } else if (t === 'spacer') {
      e = el('div')
      e.style.height = `${px(value(node, 'size'), 16)}px`
    } else if (t === 'break') {
      e = el('br')
    } else if (t === 'codeblock') {
      e = el('pre', 'jp-code')
      e.textContent = node.content?.join('') ?? ''
    } else {
      e = el('div', 'jp-unknown')
      e.title = `Unknown tag ${t}`
      for (const child of node.children ?? []) e.append(render(child))
      return e
    }
    if (node.children && !['list', 'links', 'table'].includes(t)) for (const child of node.children) e.append(render(child))
    if (['heading', 'text'].includes(t)) {
      const align = value(node, 'align')
      if (align) e.style.textAlign = align
    }
    press(e, node.on?.press)
    return e
  }

  const root = el('div', 'jp-root')
  for (const node of ir.children ?? []) root.append(render(node))
  return root
}
