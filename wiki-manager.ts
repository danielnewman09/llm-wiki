/**
 * Wiki Manager — Core file operations for the LLM Wiki vault.
 *
 * The wiki is an Obsidian-compatible markdown vault at LLM_WIKI_PATH
 * (default ~/wiki/). Pages use YAML frontmatter and [[wikilinks]].
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

// ── Path resolution ──────────────────────────────────────────────

export function getWikiPath(): string {
  const envPath = process.env["LLM_WIKI_PATH"];
  if (envPath) return envPath;
  return path.join(os.homedir(), "wiki");
}

export function ensureWikiStructure(wikiPath: string): void {
  const dirs = [
    wikiPath,
    path.join(wikiPath, "concepts"),
    path.join(wikiPath, "projects"),
    path.join(wikiPath, "sessions"),
    path.join(wikiPath, "derived"),
  ];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

// ── Frontmatter ──────────────────────────────────────────────────

export interface Frontmatter {
  type?: string;
  tags?: string[];
  created?: string;
  updated?: string;
  projects?: string[];
  concepts?: string[];
  related?: string[];
  [key: string]: unknown;
}

/**
 * Parse YAML frontmatter from markdown content.
 * Returns [frontmatter, body] tuple. No external dependencies.
 */
export function parseFrontmatter(content: string): [Frontmatter, string] {
  const lines = content.split("\n");
  if (lines[0]?.trim() !== "---") return [{}, content];

  const endIdx = lines.slice(1).findIndex((l) => l.trim() === "---");
  if (endIdx === -1) return [{}, content];

  const fmLines = lines.slice(1, endIdx + 1);
  const body = lines.slice(endIdx + 2).join("\n");
  const fm: Frontmatter = {};

  let currentKey: string | null = null;
  let currentArray: string[] = [];

  for (const line of fmLines) {
    // List item: "  - value"
    const listMatch = line.match(/^\s+-\s+(.+)$/);
    if (listMatch && currentKey) {
      currentArray.push(listMatch[1].trim());
      continue;
    }

    // Flush previous array
    if (currentKey && currentArray.length > 0) {
      fm[currentKey] = currentArray;
      currentArray = [];
      currentKey = null;
    }

    // Key: value
    const kvMatch = line.match(/^(\w[\w-]*):\s*(.*)$/);
    if (kvMatch) {
      const key = kvMatch[1];
      const value = kvMatch[2].trim();
      if (value === "") {
        currentKey = key;
        currentArray = [];
      } else {
        // Try to parse as array: [a, b, c]
        const arrMatch = value.match(/^\[(.*)\]$/);
        if (arrMatch) {
          fm[key] = arrMatch[1]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        } else {
          fm[key] = value;
        }
      }
    }
  }

  // Flush final array
  if (currentKey && currentArray.length > 0) {
    fm[currentKey] = currentArray;
  }

  return [fm, body];
}

/**
 * Serialize frontmatter + body back to markdown content.
 */
export function serializePage(fm: Frontmatter, body: string): string {
  const lines: string[] = ["---"];

  for (const [key, value] of Object.entries(fm)) {
    if (Array.isArray(value)) {
      lines.push(`${key}:`);
      for (const item of value) {
        lines.push(`  - ${item}`);
      }
    } else {
      lines.push(`${key}: ${value}`);
    }
  }

  lines.push("---");
  lines.push("");
  lines.push(body.trim());
  return lines.join("\n") + "\n";
}

// ── Page read/write ──────────────────────────────────────────────

export interface WikiPage {
  /** Path relative to wiki root */
  relPath: string;
  /** Absolute path on disk */
  absPath: string;
  /** Parsed frontmatter */
  frontmatter: Frontmatter;
  /** Body text (excluding frontmatter) */
  body: string;
  /** Raw file content */
  raw: string;
  /** File stat */
  stat: fs.Stats;
}

export function readPage(wikiPath: string, relPath: string): WikiPage | null {
  const absPath = path.join(wikiPath, relPath);
  if (!fs.existsSync(absPath)) return null;

  const raw = fs.readFileSync(absPath, "utf-8");
  const stat = fs.statSync(absPath);
  const [frontmatter, body] = parseFrontmatter(raw);

  return { relPath, absPath, frontmatter, body, raw, stat };
}

export function writePage(
  wikiPath: string,
  relPath: string,
  frontmatter: Frontmatter,
  body: string,
): string {
  const absPath = path.join(wikiPath, relPath);
  const dir = path.dirname(absPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const content = serializePage(frontmatter, body);
  fs.writeFileSync(absPath, content, "utf-8");
  return absPath;
}

export function pageExists(wikiPath: string, relPath: string): boolean {
  return fs.existsSync(path.join(wikiPath, relPath));
}

// ── Page listing ─────────────────────────────────────────────────

export interface PageSummary {
  relPath: string;
  title: string;
  type: string;
  tags: string[];
  updated: string;
  summary: string; // first paragraph of body
}

export function listPages(wikiPath: string, subdir?: string): PageSummary[] {
  const base = subdir ? path.join(wikiPath, subdir) : wikiPath;
  if (!fs.existsSync(base)) return [];

  const results: PageSummary[] = [];

  function walk(dir: string, prefix: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
      const fullPath = path.join(dir, entry.name);
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        try {
          const raw = fs.readFileSync(fullPath, "utf-8");
          const [fm, body] = parseFrontmatter(raw);
          const firstParagraph = body
            .split("\n\n")
            .find((p) => p.trim() && !p.startsWith("#") && !p.startsWith("["));
          const title = entry.name.replace(/\.md$/, "");

          results.push({
            relPath,
            title,
            type: (fm.type as string) || "unknown",
            tags: (fm.tags as string[]) || [],
            updated: (fm.updated as string) || "unknown",
            summary: firstParagraph?.trim().slice(0, 200) || "",
          });
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  walk(base, subdir || "");
  return results;
}

// ── Index management ─────────────────────────────────────────────

export function updateIndex(wikiPath: string): void {
  const concepts = listPages(wikiPath, "concepts");
  const projects = listPages(wikiPath, "projects");
  const derived = listPages(wikiPath, "derived");

  const lines: string[] = [
    "---",
    "type: index",
    `updated: ${new Date().toISOString().slice(0, 10)}`,
    "---",
    "",
    "# Wiki Index",
    "",
    `_Auto-generated: ${new Date().toISOString().slice(0, 10)}_`,
    "",
  ];

  function section(title: string, pages: PageSummary[]) {
    lines.push(`## ${title} (${pages.length})`, "");
    if (pages.length === 0) {
      lines.push("_No pages yet._", "");
      return;
    }
    for (const page of pages) {
      const tags = page.tags.length > 0 ? ` \`${page.tags.join("`, `")}\`` : "";
      lines.push(
        `- [[${page.relPath.replace(/\.md$/, "")}|${page.title}]] — ${page.summary || "_no summary_"}${tags}`,
      );
    }
    lines.push("");
  }

  section("Concepts", concepts);
  section("Projects", projects);
  section("Derived", derived);

  const indexPath = path.join(wikiPath, "index.md");
  fs.writeFileSync(indexPath, lines.join("\n"), "utf-8");
}

// ── Log management ───────────────────────────────────────────────

export function appendLog(
  wikiPath: string,
  action: string,
  details: string,
): void {
  const logPath = path.join(wikiPath, "log.md");
  const date = new Date().toISOString().slice(0, 16).replace("T", " ");
  const entry = `## [${date}] ${action}\n\n${details}\n\n`;

  if (fs.existsSync(logPath)) {
    const existing = fs.readFileSync(logPath, "utf-8");
    // Insert after the first heading (or top if none)
    const firstHeading = existing.indexOf("\n## ");
    if (firstHeading !== -1) {
      const updated =
        existing.slice(0, firstHeading + 1) + entry + existing.slice(firstHeading + 1);
      fs.writeFileSync(logPath, updated, "utf-8");
    } else {
      fs.writeFileSync(logPath, entry + existing, "utf-8");
    }
  } else {
    const header = "# Wiki Log\n\n_Chronological record of wiki operations._\n\n";
    fs.writeFileSync(logPath, header + entry, "utf-8");
  }
}

// ── Search ────────────────────────────────────────────────────────

export interface SearchResult {
  relPath: string;
  title: string;
  line: string;
  lineNumber: number;
  context: string; // surrounding paragraph
}

export function searchPages(wikiPath: string, query: string): SearchResult[] {
  const results: SearchResult[] = [];
  const lowerQuery = query.toLowerCase();

  function walk(dir: string, prefix: string) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
      const fullPath = path.join(dir, entry.name);
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        try {
          const raw = fs.readFileSync(fullPath, "utf-8");
          const bodyOnly = raw.replace(/^---[\s\S]*?---\n?/, "");
          const lines = bodyOnly.split("\n");

          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(lowerQuery)) {
              // Get surrounding paragraph context
              const start = Math.max(0, i - 2);
              const end = Math.min(lines.length, i + 3);
              const context = lines.slice(start, end).join("\n");

              results.push({
                relPath,
                title: entry.name.replace(/\.md$/, ""),
                line: lines[i].trim(),
                lineNumber: i + 1,
                context,
              });
            }
          }
        } catch {
          // Skip unreadable
        }
      }
    }
  }

  walk(wikiPath, "");
  return results;
}

// ── Wikilink extraction ──────────────────────────────────────────

/**
 * Extract [[wikilinks]] from markdown content.
 * Returns both the full link text and the target page.
 */
export function extractWikilinks(content: string): Array<{
  raw: string;
  target: string;
  alias?: string;
}> {
  const results: Array<{ raw: string; target: string; alias?: string }> = [];
  const regex = /\[\[([^\]]+)\]\]/g;
  let match;

  while ((match = regex.exec(content)) !== null) {
    const inner = match[1];
    const pipeIdx = inner.indexOf("|");
    if (pipeIdx !== -1) {
      results.push({
        raw: match[0],
        target: inner.slice(0, pipeIdx),
        alias: inner.slice(pipeIdx + 1),
      });
    } else {
      results.push({ raw: match[0], target: inner });
    }
  }

  return results;
}

/**
 * Find pages that link TO the given page (backlinks).
 */
export function findBacklinks(
  wikiPath: string,
  targetRelPath: string,
): PageSummary[] {
  const targetName = targetRelPath.replace(/\.md$/, "");
  const allPages = [
    ...listPages(wikiPath, "concepts"),
    ...listPages(wikiPath, "projects"),
    ...listPages(wikiPath, "derived"),
  ];

  const backlinks: PageSummary[] = [];
  for (const page of allPages) {
    if (page.relPath === targetRelPath) continue;
    try {
      const absPath = path.join(wikiPath, page.relPath);
      const content = fs.readFileSync(absPath, "utf-8");
      const links = extractWikilinks(content);
      if (links.some((l) => l.target === targetName || l.target === targetRelPath)) {
        backlinks.push(page);
      }
    } catch {
      // Skip
    }
  }

  return backlinks;
}

// ── Schema seed ───────────────────────────────────────────────────

export function ensureSchemaFile(wikiPath: string): void {
  const schemaPath = path.join(wikiPath, "_schema.md");
  if (fs.existsSync(schemaPath)) return;

  const content = `# Wiki Schema

This file defines the conventions and structure of this LLM-maintained wiki.
The LLM uses these rules when ingesting, querying, and maintaining the wiki.

## Directory Structure

- \`concepts/\` — High-level ideas, patterns, techniques, frameworks. Cross-project.
- \`projects/\` — Per-project summaries linking to relevant concepts.
- \`sessions/\` — Session-derived insights and summaries.
- \`derived/\` — Query answers, comparisons, analyses filed back into the wiki.
- \`index.md\` — Auto-generated catalog of all pages.
- \`log.md\` — Chronological record of wiki operations.

## Page Conventions

### Frontmatter

Every page must have YAML frontmatter with at minimum:
- \`type\`: one of \`concept\`, \`project\`, \`derived\`
- \`tags\`: list of lowercase tags for categorization
- \`created\`: ISO date (YYYY-MM-DD)
- \`updated\`: ISO date (YYYY-MM-DD)

Concept pages additionally:
- \`projects\`: list of project names this concept appears in
- \`related\`: list of related concept wikilinks

Project pages additionally:
- \`concepts\`: list of concept wikilinks this project touches

### Body Structure

- Start with a one-paragraph summary (used in index.md listings)
- Use \`##\` sections for major topics
- Use \`[[wikilinks]]\` for cross-references
- Use \`[[concepts/Page Name|Display Text]]\` for aliased links

### Naming

- Use descriptive, title-case names: \`RAG Patterns\`, \`Neo4j Graph Modeling\`
- No special characters except hyphens
- Files are \`.md\`

## Ingest Rules

When ingesting a new concept or insight:
1. **Check if it already exists.** Search \`concepts/\` for related pages.
2. **Create or update** the concept page with new information.
3. **Link to projects.** Add the project to the concept's \`projects\` list.
4. **Update the project page.** Add the concept to the project's \`concepts\` list.
5. **Add cross-references.** Link to related concepts via \`[[wikilinks]]\`.
6. **Note contradictions.** If new info conflicts with existing claims, flag it explicitly.
7. **Update index and log.** Run \`wiki_lint\` or let the tools handle this.

## Query Rules

When answering questions from the wiki:
1. Read \`index.md\` to find relevant pages.
2. Read those pages in full.
3. Synthesize an answer with \`[[wikilinks]]\` as citations.
4. Offer to file the answer as a \`derived/\` page.
5. If the answer reveals a gap, note it for future ingest.

## Lint Rules

When health-checking the wiki, look for:
- **Orphans**: pages with no inbound \`[[wikilinks]]\`
- **Stale pages**: not updated in 90+ days
- **Missing concepts**: pages mentioned in wikilinks but not yet created
- **Contradictions**: conflicting claims across pages
- **Thin pages**: pages with only frontmatter and no body
- **Broken links**: wikilinks pointing to non-existent pages

## Tone

- Technical but accessible
- Cite sources and sessions when possible
- Flag uncertainty explicitly
- Prefer precision over breadth
`;

  fs.writeFileSync(schemaPath, content.trim() + "\n", "utf-8");
}
