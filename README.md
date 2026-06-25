# llm-wiki

A [pi](https://github.com/earendil-works/pi-coding-agent) extension implementing [Karpathy's LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) as a **meta-learning tool** that tracks high-level concepts across multiple codebases.

Distinct from [codegraph](https://github.com/danielnewman/codegraph) (code-level knowledge graphs for specific codebases) — llm-wiki captures **conceptual learning**: patterns, insights, architectural ideas that emerge as you work across projects.

```
You work on codegraph (Neo4j patterns)
         ↓
You work on llm-wiki (pi extensions)
         ↓
    wiki_ingest: "Pi Extension Tool Registration"
         ↓
    wiki_link: "Pi Extensions" ↔ "MCP Servers"
         ↓
    wiki_query: "How do I handle state in pi tools?"
         ↓
    → answer cites your accumulated knowledge
```

The wiki is an Obsidian-compatible markdown vault that the LLM maintains via tools. You browse it in Obsidian's graph view to see how your learning connects.

## Quick Start

```bash
# The extension auto-discovers from ~/.pi/agent/extensions/
# Just start pi and the tools are available:

pi

# Or test in print mode:
pi --print "What wiki tools are available?"
```

The wiki vault is created at `~/wiki/` on first use. Override with `LLM_WIKI_PATH`.

## Tools

| Tool | What it does |
|------|-------------|
| `wiki_ingest` | Extract and file a concept, insight, or project summary into the wiki |
| `wiki_query` | Search wiki pages and synthesize an answer with `[[wikilink]]` citations |
| `wiki_search` | Fast grep over wiki pages (no synthesis — find pages fast) |
| `wiki_link` | Create cross-references between wiki pages |
| `wiki_lint` | Health-check: orphans, stale pages, broken links, thin pages |

## Commands

| Command | What it does |
|---------|-------------|
| `/wiki` | Show wiki status and statistics |

## Vault Structure

```
~/wiki/
├── concepts/             # Cross-project ideas, patterns, techniques
│   └── llm-wiki-pattern.md
├── projects/             # Per-project summaries linking to concepts
│   └── llm-wiki.md
├── derived/              # Query answers filed back into the wiki
├── sessions/             # Session-derived insights
├── index.md              # Auto-generated catalog of all pages
├── log.md                # Chronological operation log
└── _schema.md            # LLM instructions for wiki maintenance
```

### Page Format

Every page uses YAML frontmatter + markdown body with `[[wikilinks]]`:

```markdown
---
type: concept
tags: [llm, wiki, knowledge-management]
created: 2026-06-25
updated: 2026-06-25
projects: [llm-wiki]
---

The LLM Wiki is a pattern where an LLM incrementally builds
a persistent markdown wiki as a compounding artifact.

## Key Difference from RAG

Instead of retrieving raw chunks at query time...

## Related

- [[concepts/rag-patterns|RAG Patterns]]
- [[concepts/pi-extensions|Pi Extensions]]
```

## Use with Obsidian

Open `~/wiki/` as an Obsidian vault:

1. **Obsidian** → Open folder as vault → `~/wiki/`
2. Graph view shows your concept web
3. Backlinks panel reveals connections you didn't know existed
4. `_schema.md` guides the LLM; you can read it too

## Installation

The extension lives in `~/.pi/agent/extensions/llm-wiki/`. To install:

```bash
# Option 1: Clone and symlink
git clone https://github.com/danielnewman/llm-wiki.git
ln -sfn $(pwd)/llm-wiki ~/.pi/agent/extensions/llm-wiki

# Option 2: Copy directly
cp index.ts wiki-manager.ts ~/.pi/agent/extensions/llm-wiki/
```

No npm dependencies required — stdlib only.

## Design

### Why not codegraph?

- **codegraph** graphs a *specific codebase* — classes, methods, call graphs in Neo4j
- **llm-wiki** captures *conceptual learning* — patterns that span projects, in markdown

An insight you have while building codegraph ("Neo4j relationship modeling with neomodel") belongs in llm-wiki, not in codegraph's README. It's knowledge about *how to build things*, not about *what you built*.

### Meta-learning workflow

```
Session: working on MCP server implementation
  → LLM recognizes a reusable pattern
  → wiki_ingest: "MCP Server Tool Registration" (concept)
  → wiki_link: "MCP Servers" ↔ "Pi Extensions"

Session: debugging pi extension state management
  → wiki_search: "state management" → finds existing pages
  → wiki_ingest: update "Pi Extension State Management" with new finding
  → wiki_lint: catches broken links from rename

Session: reviewing what you know
  → wiki_query: "How does state management work across MCP and pi?"
  → LLM synthesizes from 5 concept pages + 3 project pages
  → Answer filed as derived/state-management-comparison.md
```

## Development

The extension is a standard pi extension:

- `index.ts` — Entry point, registers tools + commands
- `wiki-manager.ts` — Core file operations (read/write/list/search)

To reload after changes: `/reload` in pi, or restart pi.

## License

MIT
