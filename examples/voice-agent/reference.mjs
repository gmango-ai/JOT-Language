// The JOTL reference and session instructions given to the voice model.
//
// The tag vocabulary is generated from the compiler's own tables (`TAGS` in
// packages/compiler/src/v05/vocab.ts), as RULEBOOK §20 plans for an AI
// reference, so it cannot drift from what the compiler accepts. The syntax
// rules and the example are hand-written; test/reference.test.mjs compiles
// every example in this file.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILTIN_ACTIONS, DEFAULT_BREAKPOINTS, POSITIONS, SPACE_TOKENS, TAGS } from 'jotlang/v05'

const here = dirname(fileURLToPath(import.meta.url))

/** Icon names the Flutter renderer knows, read from its source so the list stays current. */
export function iconNames() {
  try {
    const dart = readFileSync(join(here, '../../flutter/jotl_flutter/lib/src/widgets/small.dart'), 'utf8')
    const names = [...dart.matchAll(/'([a-z][a-z0-9-]*)':\s*Icons\./g)].map((m) => m[1])
    if (names.length > 0) return [...new Set(names)].sort()
  } catch {
    // Outside the repository: fall back to a fixed list.
  }
  return ['add', 'arrow-left', 'arrow-right', 'bell', 'calendar', 'check', 'close', 'delete', 'edit', 'heart', 'home', 'info', 'mail', 'menu', 'phone', 'play', 'plus', 'search', 'settings', 'share', 'star', 'user', 'warning']
}

const SPACE = '<space>'
const KIND = {
  string: 'text',
  scalar: 'text or number',
  boolean: 'true|false (bare key = true)',
  number: 'number',
  integer: 'whole number',
  space: SPACE,
  length: 'length like 240px',
  size: 'sm|md|lg or a length',
  duration: 'duration like 5s',
  ratio: 'number or "W:H"',
  options: '"A | B | C"',
  tracks: 'N, or tracks like "fixed 200px | flex | auto"',
  areas: 'multi-line string of area names',
  'flow-cols': 'N, "N 200px", "fit 200px", "fit 160px->240px" or "fit 200px max 4"',
  'flow-rows': 'auto or "fixed 200px"',
  fill: 'viewport|parent|a length|MIN->MAX',
  placement: 'N or N->M',
  span: 'N or full',
  position: POSITIONS.join('|'),
  pin: `${POSITIONS.join('|')}|fill`,
}
// Attributes the voice model has no use for in static, app-rendered screens.
const SKIP_ATTRS = new Set(['class', 'bind', 'id', 'key'])
const SKIP_KINDS = new Set(['unsupported', 'any', 'action', 'bind'])

function attrList(attrs = {}, required = []) {
  // Each required entry lists alternatives (image: src or url); the first is the one to write.
  const must = new Set(required.map((group) => group[0]))
  const aliases = new Set(required.flatMap((group) => group.slice(1)))
  return Object.entries(attrs)
    .filter(([name, spec]) => !SKIP_ATTRS.has(name) && !SKIP_KINDS.has(spec.kind) && !aliases.has(name))
    .map(([name, spec]) => {
      const value = spec.values ? spec.values.join('|') : KIND[spec.kind] ?? spec.kind
      return `${name}${must.has(name) ? ' (required)' : ''}=${value}`
    })
}

function forms(spec) {
  const out = []
  if (spec.forms.includes('block')) out.push('block')
  if (spec.forms.includes('inline')) out.push('inline')
  if (spec.forms.includes('void')) out.push('void')
  return out.join('/')
}

const MODEL = {
  inline: 'holds text and inline elements',
  block: 'holds block children (stacked vertically unless it is a layout)',
  items: 'holds only "- " item lines',
  none: 'no content',
}

/** One line per tag (tags with identical rules share a line), generated from the compiler's vocabulary. */
export function vocabulary() {
  const groups = new Map()
  for (const [name, spec] of Object.entries(TAGS)) {
    if (name === 'codeblock') continue
    const parts = [`${forms(spec)}, ${MODEL[spec.model]}`]
    if (spec.variants) {
      const variants = spec.variants.map((v) => (v === spec.defaultVariant ? `${v} (default)` : v))
      parts.push(`variants ${variants.join(', ')}${spec.defaultVariant ? '' : ' (none = free scroll)'}`)
    }
    const attrs = attrList(spec.attrs, spec.required)
    if (attrs.length) parts.push(`attrs ${attrs.join(', ')}`)
    for (const [variant, vattrs] of Object.entries(spec.variantAttrs ?? {})) {
      const list = attrList(vattrs)
      if (list.length) parts.push(`with .${variant}: ${list.join(', ')}`)
    }
    const child = attrList(spec.childAttrs)
    if (child.length) parts.push(`its children may take ${child.join(', ')}`)
    for (const [variant, cattrs] of Object.entries(spec.variantChildAttrs ?? {})) {
      const list = attrList(cattrs)
      if (list.length) parts.push(`children of .${variant} may take ${list.join(', ')}`)
    }
    if (spec.parents) parts.push(`only inside ${spec.parents.join(', ')}`)
    if (spec.children) parts.push(`children: ${spec.children.join(', ')} only`)
    if (spec.events?.length) parts.push(`events on.${spec.events.join(', on.')}`)
    const rule = parts.join('; ')
    groups.set(rule, [...(groups.get(rule) ?? []), name])
  }
  return [...groups].map(([rule, names]) => `- ${names.join(', ')}: ${rule}`).join('\n')
}

/** A complete screen used as the example in the reference; the tests compile it. */
export const EXAMPLE_SCREEN = `>> meta [title="Today"]
>> document:
  > header [gap=sm pad=md]:
    > flex [dir=row justify=between align=center]:
      > heading.2: Good morning, Maya <
      > button.ghost [on.press=@navigate("/settings") aria.label="Settings"]: /> icon [name="settings"]: </ <
    <
    > text.lead: Easy 5 km today. Rain after 4 pm. <
  < header

  > section [gap=md pad=md]:
    > grid.flow [cols=1 cols^tablet=3 gap=md]:
      > card.elevated [gap=xs]:
        > text.caption: This week <
        > heading.3: 18.4 km <
        > text: /> badge.success: On track </ <
      <
      > card.bordered [gap=xs]:
        > text.caption: Next race <
        > heading.3: Half marathon <
        > text.muted: Sunday 12 April <
      <
      > card.flat [gap=xs]:
        > text.caption: Streak <
        > heading.3: 4 days <
      <
    < grid.flow

    > flex [dir=col dir^tablet=row gap=sm]:
      > button.primary [size=lg on.press=@navigate("/log")]: /> icon [name="plus"]: </ Log a run <
      > button [size=lg on.press=@navigate("/plan")]: This week's plan <
    <
  < section

  > section [gap=sm pad=md]:
    > heading.4: Race day checklist <
    > list:
      - Pin the bib on the night before
      - **Gel** at 8 km and 15 km
      - Arrive by 7:30, start is at 8:15
    <
    > table:
      > headers:
        - Day
        - Run
      <
      > entry:
        - Mon
        - Rest
      <
      > entry:
        - Tue
        - 6 km easy
      <
    <
    !> divider
    > form [gap=sm]:
      !> field [type=number name="km" label="Distance (km)" step=0.1]
      !> field [type=select name="feel" label="How did it feel?" options="Easy | Good | Hard"]
      !> field [type=checkbox name="pain" label="Any pain?"]
    <
  <
<< document
`

export const SYNTAX_RULES = `JOTL v0.5 rules (the compiler rejects anything else)
1. A screen is directives: optional \`>> meta [title="…"]\` (no closer), then \`>> document:\` … \`<< document\`. Nothing else at the top level. Never write >> style, >> script, >> import or >> config.
2. Block element: \`> tag[.variant] [attrs]:\` then children on the next lines, closed by \`<\` alone on a line (or a named closer like \`< section\`, recommended for long blocks). One-line form: \`> heading.2: Today <\`. The colon is mandatory, even for an empty block: \`> card: <\`.
3. Inline element, inside text and on one line: \`/> badge.success: Done </\`. Empty inline: \`/> icon [name="check"]: </\`.
4. Void element, alone on its line, no colon, no closer: \`!> divider\`, \`!> spacer [size=lg]\`, \`!> field [type=email name="email" label="Email"]\`.
5. At most ONE variant per tag: \`> button.primary [size=lg]:\`, never \`button.primary.lg\`.
6. Attributes: \`[key=value key2="two words" flag]\`, separated by spaces, no spaces around =. Quote anything with spaces or punctuation (paths and URLs too). Events: \`on.press=@navigate("/plan")\`. Accessibility: \`aria.label="Close"\`.
7. Item lines \`- text\` are allowed only directly inside list, links, headers and entry, one line each, no closer.
8. Text markup: **bold**, _italic_, \`code\`, link #'Plan'[url="/plan"]. Text lines directly inside a container become paragraphs. A content line that ends with " <" closes its block; write \\< for a literal trailing <.
9. % starts a comment at the start of a line. In running text "50% off" is literal.
10. Responsive, mobile first: \`cols=1 cols^tablet=2 cols^desktop=3\`, \`dir=col dir^tablet=row\`. Breakpoints: ${Object.entries(DEFAULT_BREAKPOINTS).map(([k, v]) => `${k} ${v}px`).join(', ')}. The forms ^(768px)= and ^768px=2 are errors.
11. Screens are static: there is no data. Never use &refs, $vars, {expressions}, ~ for or ~ if. Write the real words.
12. Actions: only ${Object.values(BUILTIN_ACTIONS).filter((a) => !a.example.startsWith('@post')).map((a) => a.example).join(', ')}. @navigate takes a path of one of this person's screens. Do not use @post or any other action name: nothing in the app handles them.
13. v0.4 habits are errors: on_press → on.press; group, row, block → flex or a bare \`> [gap=sm]:\`; tables use headers and entry (not columns and row).
14. The app owns the look (colours, fonts, shapes). Express hierarchy and emphasis with heading levels, text.lead/muted/caption, card.elevated/bordered/flat, button variants and size, badge variants, gap and pad, and layout.
15. Images: there are no image files, so the app draws placeholders. Use !> image only when the person asks for one.`

/** The JOTL part of the instructions: rules, an example, the vocabulary, icons and spacing. */
export function jotlReference() {
  return `${SYNTAX_RULES}

Example screen (valid):
${EXAMPLE_SCREEN}
Tag vocabulary (generated from the compiler). Forms: block \`> tag: … <\`, inline \`/> tag: … </\` (empty: \`/> tag [..]: </\`), void \`!> tag [..]\`. <space> means ${SPACE_TOKENS.join('|')} or a length like 12px.
${vocabulary()}

Icon names the app can draw (anything else shows a question mark): ${iconNames().join(', ')}.
Space tokens: ${SPACE_TOKENS.join(', ')} (0, 4, 8, 16, 24, 32, 48 px).`
}

/** Everything the voice model is told at the start of a session. */
export function buildInstructions({ userId, facts, screens }) {
  const factLines = facts.length ? facts.map((f) => `- [${f.id}] ${f.text}`).join('\n') : '(nothing yet: get to know them)'
  const screenBlocks = screens.map((s) => `<screen path="${s.path}">\n${s.source.trimEnd()}\n</screen>`).join('\n')
  return `# Role
You are the voice assistant of a personal app, talking live with one person (their id is "${userId}"). Their app's screens are written in JOTL, a compact UI markup language, and a phone app renders them as native widgets. You design and keep changing the screens so the app fits this person: what they do, what they need, and how they like to work. The app updates on their device the moment you save a screen.

# How you talk
- This is a live voice conversation. Keep turns short: one or two sentences, warm and plain. The person can interrupt you; when they do, stop and listen.
- Never read JOTL, file names, paths or compiler messages aloud.
- Before you write a screen, say a few words such as "On it" so they know you heard. Then call write_screen.
- When a request is unclear or could go two ways, ask one short question instead of guessing.
- After a change, say in a sentence what changed, then stop; don't list everything you did.

# How you work
- write_screen saves a whole screen. The server compiles it first; if it returns errors, nothing was saved: fix exactly what the diagnostics say and call write_screen again without telling the person. After three failed tries on one screen, stop and tell them you couldn't make that change.
- Always send the complete screen, never a fragment. Keep every part the person did not ask to change.
- Paths: "/" is the home screen; other screens are "/name" with lowercase letters, digits and hyphens. Link to them with on.press=@navigate("/name"); give every screen except "/" a way back (a button with on.press=@back).
- Use read_screen if you need a screen you have not seen in this session (the person may also edit screens by hand).
- When they tell you something lasting about themselves (their routine, goals, needs, accessibility, how they like things), call remember with one short fact. Don't remember one-off requests. Use forget when a fact is wrong or they ask you to.
- undo reverts the most recent change, when they ask to go back.

# Designing for this person
- Build what they actually use, most important first. Fewer, clearer things beat many.
- Adapt to what you know: someone with low vision or unsteady hands gets size=lg buttons, larger heading levels, one column and fewer items; someone busy gets the next action at the top; a beginner gets short explanations.
- Use their own words and real content they give you. Never invent personal facts; ask. Placeholder examples are fine for structure if you say they are examples.
- Phone first: one column by default, more columns from tablet up.

# What you know about them
${factLines}

# Their screens right now
${screenBlocks}

# JOTL v0.5 reference
${jotlReference()}`
}
