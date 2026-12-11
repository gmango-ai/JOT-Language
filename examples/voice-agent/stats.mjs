// The language-test numbers, from the logged tool calls and model responses:
// how often the model's JOTL compiles on the first try, how often a retry with
// the diagnostics fixes it, which diagnostics it hits, and what it costs.

/**
 * @param {object[]} tools      entries of tools.jsonl
 * @param {object[]} responses  entries of responses.jsonl
 */
export function summarize(tools, responses) {
  const writes = tools.filter((t) => t.tool === 'write_screen' && t.attempt)
  const first = writes.filter((w) => w.attempt === 1)
  const retries = writes.filter((w) => w.attempt > 1)
  const errorsOf = (w) => (w.ok ? [] : (w.diagnostics ?? []).filter((d) => d.severity === 'error').map((d) => d.code))
  const codes = {}
  for (const w of writes) for (const code of errorsOf(w)) codes[code] = (codes[code] ?? 0) + 1
  const sum = (f) => responses.reduce((n, r) => n + (f(r.usage ?? {}) ?? 0), 0)
  return {
    writes: writes.length,
    saved: writes.filter((w) => w.ok).length,
    firstTry: first.length,
    firstTryOk: first.filter((w) => w.ok).length,
    retries: retries.length,
    retriesOk: retries.filter((w) => w.ok).length,
    gaveUp: writes.filter((w) => !w.ok && w.attempt >= 3).length,
    errorCodes: Object.entries(codes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    avgChars: writes.length ? Math.round(writes.reduce((n, w) => n + (w.chars ?? 0), 0) / writes.length) : 0,
    responses: responses.length,
    inputTokens: sum((u) => u.input_tokens),
    cachedTokens: sum((u) => u.input_token_details?.cached_tokens),
    outputTokens: sum((u) => u.output_tokens),
    outputAudioTokens: sum((u) => u.output_token_details?.audio_tokens),
    recent: writes
      .slice(-50)
      .reverse()
      .map((w) => ({ at: w.at, path: w.path, attempt: w.attempt, ok: w.ok, chars: w.chars, codes: errorsOf(w) })),
  }
}
