import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TAGS } from 'jotlang/v05'
import { EXAMPLE_SCREEN, buildInstructions, iconNames, jotlReference, vocabulary } from '../reference.mjs'
import { STARTER_SCREEN } from '../store.mjs'
import { checkScreen } from '../tools.mjs'

test('the example screen in the prompt compiles with no diagnostics', () => {
  const { ok, diagnostics } = checkScreen(EXAMPLE_SCREEN)
  assert.ok(ok)
  assert.deepEqual(diagnostics, [])
})

test('the starter screen compiles with no diagnostics', () => {
  assert.deepEqual(checkScreen(STARTER_SCREEN).diagnostics, [])
})

test('the vocabulary is generated from the compiler and names every tag', () => {
  const text = vocabulary()
  for (const tag of Object.keys(TAGS)) assert.match(text, new RegExp(`\\b${tag}\\b`), tag)
})

test('icon names come from the Flutter renderer', () => {
  const names = iconNames()
  assert.ok(names.length >= 40)
  for (const name of ['home', 'settings', 'plus', 'arrow-left']) assert.ok(names.includes(name), name)
})

test('instructions carry the facts, the screens and the reference', () => {
  const text = buildInstructions({ userId: 'ana', facts: [{ id: 'f1', text: 'Has low vision.' }], screens: [{ path: '/', source: STARTER_SCREEN }] })
  assert.match(text, /\[f1\] Has low vision\./)
  assert.match(text, /<screen path="\/">/)
  assert.ok(text.includes(jotlReference()))
  assert.ok(text.length < 20_000, `instructions are ${text.length} chars`)
})
