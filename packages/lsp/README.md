# jotlang-lsp

The JOTL Language Server — implements the Language Server Protocol (LSP) to provide editor intelligence for `.jot` files in any editor that supports LSP.

## What it provides

For JOTL v0.5 (language id `jotlang`, the default for `.jot`):

- **Diagnostics** from the v0.5 compiler, the same as `jotl check`, using the nearest `jotl.config.jot`. Each one has its code, and its hint on a second line.
- **Completions**:
  - tags for `>`, `!>` and `/>`, each list showing only the tags that form allows
  - variants after `tag.`
  - attributes, including the ones a parent gives its children (`grow`, `pin`, grid placement)
  - enum, spacing and boolean values
  - `on.` events and `aria.` names
  - breakpoints after `^`, the defaults plus the ones declared in `breakpoints { }`
  - actions after `@`: the built-in ones and those already used in the file
  - `&` data paths and `$` loop variables, one segment at a time
  - `~ for` / `~ if` snippets, the closer for the open block, and directives
- **Hover** for tags, variants, attributes, actions, control lines and directives. With a `screen.data.json` next to `screen.jot`, hovering `&path` or `$var.path` shows the sample value.

For JOTL v0.4 (language id `jotlang-v04`), the earlier features are unchanged: the v0.4 tokenizer's diagnostics, completions and hover (D46).

The server is bundled with esbuild into one file, `dist/server.js`, which includes the compiler. Build it with `npm run build -w jotlang-lsp`.

## Installation

```bash
npm install -g jotlang-lsp
```

This installs the `jotlang-lsp` binary, which communicates over stdio (the default transport for LSP).

## Editor setup

### VS Code / Cursor

Install the [JOTLANG Language Support extension](../vscode-extension). It bundles this server internally, so there is nothing else to install. For v0.4 files, choose the **JOTL v0.4** language mode.

### Neovim (nvim-lspconfig)

```lua
local lspconfig = require('lspconfig')
local configs = require('lspconfig.configs')

if not configs.jotl then
  configs.jotl = {
    default_config = {
      cmd = { 'jotlang-lsp', '--stdio' },
      filetypes = { 'jotl' },
      root_dir = lspconfig.util.root_pattern('package.json', '.git'),
      settings = {},
    },
  }
end

lspconfig.jotl.setup({})
```

### Zed

Use the extension in [`packages/zed-extension`](../zed-extension). It adds the Tree-sitter grammar and starts this server.

### Helix

In your `languages.toml`:

```toml
[[language]]
name = "jotlang"
scope = "source.jotlang"
file-types = ["jot"]
language-servers = ["jotlang-lsp"]

[language-server.jotlang-lsp]
command = "jotlang-lsp"
args = ["--stdio"]
```

## Architecture

The server has three layers:

1. **Data** (`src/data/`) — static registries of sigils, tags, and attributes. The canonical source of truth for what JOTL knows about itself.
2. **Parser** (`src/parser/`) — a lightweight token-stream tokenizer with position indexing. This is separate from the compiler's Peggy grammar because LSP needs per-character classification for hover and cursor queries, not full AST construction.
3. **Features** (`src/features/`) — diagnostics, completions, and hover providers. Each consumes the token stream and data registries to produce LSP responses.

The `server.ts` entry wires the features to the LSP connection and manages per-document analysis caching.

## Development

```bash
# Build
npm run build

# Type check
npm run typecheck

# Run the smoke test
npm run test
```

## License

MIT
