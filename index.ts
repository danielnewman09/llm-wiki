/**
 * LLM Wiki — A pi extension for meta-learning across codebases.
 *
 * Implements Karpathy's LLM Wiki pattern as a pi-native toolset.
 * Maintains an Obsidian-compatible markdown vault that tracks
 * high-level concepts, patterns, and insights as you work across
 * multiple projects.
 *
 * Tools (for the LLM):
 *   wiki_ingest  — Extract and file a concept/insight into the wiki
 *   wiki_query   — Search wiki pages and synthesize an answer
 *   wiki_search  — Fast grep over wiki pages (no synthesis)
 *   wiki_link    — Create a cross-reference between pages
 *   wiki_lint    — Health-check the wiki for issues
 *
 * Commands (for the user):
 *   /wiki        — Show wiki status and stats
 *   /wiki-search — Search the wiki interactively
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import * as path from "node:path";
import * as fs from "node:fs";

import {
  getWikiPath,
  ensureWikiStructure,
  ensureSchemaFile,
  readPage,
  writePage,
  pageExists,
  listPages,
  updateIndex,
  appendLog,
  searchPages,
  extractWikilinks,
  findBacklinks,
  parseFrontmatter,
  type Frontmatter,
  type PageSummary,
} from "./wiki-manager";

// ── Helpers ──────────────────────────────────────────────────────

function slugify(name: string): string {
  return name
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();
}

function titleCase(name: string): string {
  return name
    .split(/[\s-]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Determine the page category from the name or explicit type.
 * Returns the subdirectory: "concepts", "projects", "derived"
 */
function inferCategory(
  name: string,
  explicitType?: string,
): "concepts" | "projects" | "derived" {
  if (explicitType === "project") return "projects";
  if (explicitType === "derived") return "derived";
  return "concepts";
}

/**
 * Build the relative path for a page given its name and category.
 */
function pagePath(name: string, category: string): string {
  return `${category}/${slugify(name)}.md`;
}

/**
 * Format a list of pages for display.
 */
function formatPageList(pages: PageSummary[], maxShow = 20): string {
  if (pages.length === 0) return "  _none_";

  const display = pages.slice(0, maxShow);
  let output = "";
  for (const p of display) {
    const tags = p.tags.length > 0 ? ` [${p.tags.join(", ")}]` : "";
    output += `  - [[${p.relPath.replace(/\.md$/, "")}|${p.title}]] (${p.type}${tags})\n`;
  }
  if (pages.length > maxShow) {
    output += `  - ... and ${pages.length - maxShow} more\n`;
  }
  return output;
}

// ── Extension ────────────────────────────────────────────────────

export default function (pi: ExtensionAPI) {
  const wikiPath = getWikiPath();

  // Ensure wiki directory structure exists on startup
  ensureWikiStructure(wikiPath);
  ensureSchemaFile(wikiPath);

  // ── wiki_ingest tool ───────────────────────────────────────

  pi.registerTool({
    name: "wiki_ingest",
    label: "Wiki Ingest",
    description:
      "Extract and file a concept, insight, or project summary into the wiki. " +
      "Use this when the user discovers a reusable pattern, learns something across projects, " +
      "or wants to document a high-level takeaway. This is NOT for project-specific README content " +
      "or code-level documentation — those belong in the project repo.",
    promptSnippet:
      "File a concept, insight, or project summary into the personal learning wiki",
    promptGuidelines: [
      "Use wiki_ingest when the user discovers a reusable pattern, learns a new technique, " +
        "or wants to capture a meta-level insight that spans multiple projects. " +
        "Do NOT use for project-specific docs (those go in the project's README or AGENTS.md). " +
        "Before ingesting, search for existing related concepts with wiki_search.",
      "Use wiki_ingest action='update' to add new information to an existing concept page " +
        "rather than creating a duplicate. When updating, note contradictions if new info conflicts.",
    ],
    parameters: Type.Object({
      action: StringEnum(["create", "update"] as const, {
        description:
          "create a new page or update an existing one",
      }),
      name: Type.String({
        description:
          "Concept or project name. Use title-case descriptive names like 'RAG Patterns' or 'Neo4j Graph Modeling'",
      }),
      type: StringEnum(["concept", "project", "derived"] as const, {
        description:
          "Page type: 'concept' for cross-project ideas/patterns, 'project' for per-project summaries, 'derived' for query answers",
      }),
      content: Type.String({
        description:
          "Markdown content for the page body. Use ## sections, [[wikilinks]] for cross-references. Start with a one-paragraph summary. For updates, describe what changed and why.",
      }),
      tags: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "Lowercase tags for categorization, e.g. ['rag', 'retrieval', 'llm']",
        }),
      ),
      related: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "Names of related concepts to link to via [[wikilinks]]. The tool creates the links automatically.",
        }),
      ),
      project: Type.Optional(
        Type.String({
          description:
            "Project name this concept/insight relates to. Will update/create the project page too.",
        }),
      ),
    }),

    async execute(_toolCallId, params) {
      const category = inferCategory(params.name, params.type);
      const relPath = pagePath(params.name, category);
      const now = today();
      const existing = readPage(wikiPath, relPath);

      // Build body with wikilinks
      let body = params.content;
      if (params.related && params.related.length > 0) {
        body += "\n\n## Related\n\n";
        for (const related of params.related) {
          const relatedSlug = slugify(related);
          body += `- [[concepts/${relatedSlug}|${related}]]\n`;
        }
      }

      // Build frontmatter
      let fm: Frontmatter;

      if (params.action === "update" && existing) {
        // Merge with existing frontmatter
        fm = { ...existing.frontmatter };
        fm.updated = now;
        if (params.tags) {
          const existingTags = (fm.tags as string[]) || [];
          const newTags = params.tags.filter((t) => !existingTags.includes(t));
          fm.tags = [...existingTags, ...newTags];
        }
        if (params.project) {
          const existingProjects = (fm.projects as string[]) || [];
          if (!existingProjects.includes(params.project)) {
            fm.projects = [...existingProjects, params.project];
          }
        }
        // Prepend update note
        body = `> _Updated ${now}: added new information._\n\n${body}`;
      } else {
        // Create new
        fm = {
          type: params.type,
          tags: params.tags || [],
          created: now,
          updated: now,
        };
        if (category === "concepts" && params.project) {
          fm.projects = [params.project];
        }
        if (category === "projects") {
          fm.concepts = params.related || [];
        }
      }

      // Write the page
      const absPath = writePage(wikiPath, relPath, fm, body);

      // If a project is specified, update/create the project page too
      if (params.project && category !== "projects") {
        const projectRelPath = pagePath(params.project, "projects");
        const projectExists = pageExists(wikiPath, projectRelPath);

        if (projectExists) {
          const projPage = readPage(wikiPath, projectRelPath)!;
          const projFm = { ...projPage.frontmatter };
          projFm.updated = now;
          const existingConcepts = (projFm.concepts as string[]) || [];
          const conceptLink = `[[${relPath.replace(/\.md$/, "")}|${params.name}]]`;
          if (!existingConcepts.includes(conceptLink)) {
            projFm.concepts = [...existingConcepts, conceptLink];
          }
          writePage(wikiPath, projectRelPath, projFm, projPage.body);
        } else {
          writePage(
            wikiPath,
            projectRelPath,
            {
              type: "project",
              tags: [],
              created: now,
              updated: now,
              concepts: [`[[${relPath.replace(/\.md$/, "")}|${params.name}]]`],
            },
            `# ${titleCase(params.project)}\n\n_Project page tracking concepts and insights from ${titleCase(params.project)}._\n\n## Concepts\n\n- [[${relPath.replace(/\.md$/, "")}|${params.name}]]\n`,
          );
        }
      }

      // Update index and log
      updateIndex(wikiPath);
      appendLog(
        wikiPath,
        `ingest | ${params.action} | ${params.name}`,
        `**Action:** ${params.action}\n**Type:** ${params.type}\n**Path:** ${relPath}\n${params.project ? `**Project:** ${params.project}\n` : ""}**Tags:** ${(params.tags || []).join(", ") || "none"}`,
      );

      const actionVerb = params.action === "create" ? "Created" : "Updated";
      return {
        content: [
          {
            type: "text",
            text:
              `${actionVerb} ${params.type} page: **${params.name}**\n` +
              `Path: \`${relPath}\`\n` +
              `Full path: ${absPath}\n` +
              (params.project
                ? `Linked to project: **${params.project}**\n`
                : "") +
              `Tags: ${(params.tags || []).join(", ") || "none"}`,
          },
        ],
        details: {
          action: params.action,
          type: params.type,
          name: params.name,
          relPath,
          absPath,
        },
      };
    },
  });

  // ── wiki_query tool ────────────────────────────────────────

  pi.registerTool({
    name: "wiki_query",
    label: "Wiki Query",
    description:
      "Ask a question against the wiki. Searches relevant pages and synthesizes an answer with citations.",
    promptSnippet:
      "Search the wiki and synthesize an answer with [[wikilink]] citations",
    promptGuidelines: [
      "Use wiki_query to answer user questions about concepts, patterns, or insights tracked in the wiki. " +
        "This reads wiki pages AND synthesizes — if you just need to find pages, use wiki_search.",
    ],
    parameters: Type.Object({
      question: Type.String({
        description: "Question to answer from wiki knowledge",
      }),
    }),

    async execute(_toolCallId, params) {
      // Step 1: Read the index to find relevant pages
      const indexPath = path.join(wikiPath, "index.md");
      let relevantPages: PageSummary[] = [];

      if (fs.existsSync(indexPath)) {
        const indexContent = fs.readFileSync(indexPath, "utf-8");
        // Extract page references from index that match question keywords
        const keywords = params.question.toLowerCase().split(/\s+/).filter(w => w.length > 2);
        const allPages = [
          ...listPages(wikiPath, "concepts"),
          ...listPages(wikiPath, "projects"),
          ...listPages(wikiPath, "derived"),
        ];

        // Score pages by keyword match in title, tags, summary
        const scored = allPages.map((p) => {
          let score = 0;
          const haystack = `${p.title} ${p.tags.join(" ")} ${p.summary}`.toLowerCase();
          for (const kw of keywords) {
            if (haystack.includes(kw)) score += 1;
            if (p.title.toLowerCase().includes(kw)) score += 3;
            if (p.tags.some(t => t.includes(kw))) score += 2;
          }
          return { page: p, score };
        });

        relevantPages = scored
          .filter((s) => s.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 8)
          .map((s) => s.page);
      }

      // Step 2: Read relevant pages
      const pageContents: Array<{
        title: string;
        relPath: string;
        body: string;
        tags: string[];
      }> = [];

      for (const p of relevantPages) {
        try {
          const content = fs.readFileSync(path.join(wikiPath, p.relPath), "utf-8");
          const [_, body] = parseFrontmatter(content);
          pageContents.push({
            title: p.title,
            relPath: p.relPath,
            body: body.slice(0, 3000), // Truncate long pages
            tags: p.tags,
          });
        } catch {
          // skip
        }
      }

      if (pageContents.length === 0) {
        return {
          content: [
            {
              type: "text",
              text:
                `No relevant wiki pages found for: "${params.question}"\n\n` +
                `The wiki currently has:\n` +
                `- ${listPages(wikiPath, "concepts").length} concept pages\n` +
                `- ${listPages(wikiPath, "projects").length} project pages\n` +
                `- ${listPages(wikiPath, "derived").length} derived pages\n\n` +
                `Consider using wiki_ingest to add relevant knowledge, or try a different search term.`,
            },
          ],
          details: { found: 0 },
        };
      }

      // Step 3: Present context for synthesis
      const contextText = pageContents
        .map(
          (p) =>
            `### [[${p.relPath.replace(/\.md$/, "")}|${p.title}]]\n` +
            (p.tags.length > 0 ? `Tags: ${p.tags.join(", ")}\n\n` : "\n") +
            p.body,
        )
        .join("\n\n---\n\n");

      return {
        content: [
          {
            type: "text",
            text:
              `Found ${pageContents.length} relevant wiki pages for: "${params.question}"\n\n` +
              `---\n\n${contextText}\n\n---\n\n` +
              `Synthesize an answer from the above pages. Use [[wikilinks]] for citations. ` +
              `If the answer reveals a gap, suggest using wiki_ingest to fill it. ` +
              `Offer to file the answer as a derived page if it adds lasting value.`,
          },
        ],
        details: {
          found: pageContents.length,
          pages: pageContents.map((p) => p.relPath),
        },
      };
    },
  });

  // ── wiki_search tool ───────────────────────────────────────

  pi.registerTool({
    name: "wiki_search",
    label: "Wiki Search",
    description:
      "Fast grep over wiki pages. Returns matching lines with context. Use this to find existing pages before ingesting or to locate specific information.",
    promptSnippet: "Search wiki pages for text (grep, no synthesis)",
    promptGuidelines: [
      "Use wiki_search before wiki_ingest to check if a concept already exists. " +
        "Also use it to find specific pages when you know keywords but not the exact page name.",
    ],
    parameters: Type.Object({
      query: Type.String({
        description: "Text to search for in wiki pages (case-insensitive)",
      }),
      max_results: Type.Optional(
        Type.Number({
          description: "Maximum results to return (default: 15)",
        }),
      ),
    }),

    async execute(_toolCallId, params) {
      const results = searchPages(wikiPath, params.query);
      const max = params.max_results || 15;
      const display = results.slice(0, max);

      if (display.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `No matches found for: "${params.query}"`,
            },
          ],
          details: { query: params.query, matches: 0 },
        };
      }

      const output = display
        .map(
          (r) =>
            `**[[${r.relPath.replace(/\.md$/, "")}|${r.title}]]** (line ${r.lineNumber}):\n` +
            `> ${r.line}\n`,
        )
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text:
              `Found ${results.length} matches for "${params.query}"` +
              (results.length > max
                ? ` (showing ${max})`
                : "") +
              `:\n\n${output}`,
          },
        ],
        details: {
          query: params.query,
          matches: results.length,
          shown: display.length,
        },
      };
    },
  });

  // ── wiki_link tool ─────────────────────────────────────────

  pi.registerTool({
    name: "wiki_link",
    label: "Wiki Link",
    description:
      "Create a cross-reference between two wiki pages. Updates the frontmatter 'related' or 'concepts' fields and adds [[wikilinks]] in the body.",
    promptSnippet:
      "Create [[wikilink]] cross-references between wiki pages",
    parameters: Type.Object({
      source: Type.String({
        description:
          "Name of the source concept/page (e.g., 'RAG Patterns')",
      }),
      target: Type.String({
        description:
          "Name of the target concept/page to link to",
      }),
      relationship: Type.Optional(
        Type.String({
          description:
            "Optional relationship label, e.g., 'builds on', 'contrasts with', 'related to'",
        }),
      ),
    }),

    async execute(_toolCallId, params) {
      const sourcePath = pagePath(params.source, "concepts");
      const targetPath = pagePath(params.target, "concepts");

      const sourcePage = readPage(wikiPath, sourcePath);
      const targetPage = readPage(wikiPath, targetPath);

      if (!sourcePage && !pageExists(wikiPath, sourcePath.replace("concepts/", "projects/"))) {
        return {
          content: [
            {
              type: "text",
              text: `Source page "${params.source}" not found in wiki. Use wiki_ingest to create it first.`,
            },
          ],
          details: { error: "source_not_found", source: params.source },
        };
      }

      if (!targetPage && !pageExists(wikiPath, targetPath.replace("concepts/", "projects/"))) {
        return {
          content: [
            {
              type: "text",
              text: `Target page "${params.target}" not found in wiki. Use wiki_ingest to create it first.`,
            },
          ],
          details: { error: "target_not_found", target: params.target },
        };
      }

      const now = today();
      const results: string[] = [];

      // Update source page
      if (sourcePage) {
        const sourceFm = { ...sourcePage.frontmatter };
        sourceFm.updated = now;
        const existingRelated = (sourceFm.related as string[]) || [];
        const targetLink = `[[concepts/${slugify(params.target)}|${params.target}]]`;
        if (!existingRelated.includes(targetLink)) {
          sourceFm.related = [...existingRelated, targetLink];
        }

        let sourceBody = sourcePage.body;
        const linkText = params.relationship
          ? `- ${params.relationship}: [[concepts/${slugify(params.target)}|${params.target}]]`
          : `- [[concepts/${slugify(params.target)}|${params.target}]]`;

        if (!sourceBody.includes(`[[concepts/${slugify(params.target)}`)) {
          if (sourceBody.includes("## Related")) {
            sourceBody = sourceBody.replace("## Related", `## Related\n\n${linkText}`);
          } else {
            sourceBody += `\n\n## Related\n\n${linkText}\n`;
          }
        }

        writePage(wikiPath, sourcePath, sourceFm, sourceBody);
        results.push(`Updated source: **${params.source}**`);
      }

      // Update target page (reciprocal)
      if (targetPage) {
        const targetFm = { ...targetPage.frontmatter };
        targetFm.updated = now;
        const existingRelated = (targetFm.related as string[]) || [];
        const sourceLink = `[[concepts/${slugify(params.source)}|${params.source}]]`;
        if (!existingRelated.includes(sourceLink)) {
          targetFm.related = [...existingRelated, sourceLink];
        }

        let targetBody = targetPage.body;
        if (!targetBody.includes(`[[concepts/${slugify(params.source)}`)) {
          const linkText = `- [[concepts/${slugify(params.source)}|${params.source}]]`;
          if (targetBody.includes("## Related")) {
            targetBody = targetBody.replace("## Related", `## Related\n\n${linkText}`);
          } else {
            targetBody += `\n\n## Related\n\n${linkText}\n`;
          }
        }

        writePage(wikiPath, targetPath, targetFm, targetBody);
        results.push(`Updated target: **${params.target}**`);
      }

      updateIndex(wikiPath);
      appendLog(
        wikiPath,
        "link",
        `Linked **${params.source}** ↔ **${params.target}**` +
          (params.relationship ? ` (${params.relationship})` : ""),
      );

      return {
        content: [
          {
            type: "text",
            text: results.join("\n") + "\n\nCross-reference created successfully.",
          },
        ],
        details: {
          source: params.source,
          target: params.target,
          relationship: params.relationship,
        },
      };
    },
  });

  // ── wiki_lint tool ─────────────────────────────────────────

  pi.registerTool({
    name: "wiki_lint",
    label: "Wiki Lint",
    description:
      "Health-check the wiki. Reports orphans, stale pages, broken links, thin pages, and missing concept references.",
    promptSnippet:
      "Health-check the wiki: orphans, stale pages, broken links, contradictions",
    promptGuidelines: [
      "Use wiki_lint periodically to check wiki health. " +
        "Address reported issues: create missing pages for broken links, " +
        "update stale pages, add cross-references to orphans.",
    ],
    parameters: Type.Object({}),

    async execute(_toolCallId) {
      const now = today();
      const issues: string[] = [];
      const warnings: string[] = [];

      const allPages = [
        ...listPages(wikiPath, "concepts"),
        ...listPages(wikiPath, "projects"),
        ...listPages(wikiPath, "derived"),
      ];

      // 1. Orphan detection
      const orphanPages: string[] = [];
      for (const page of allPages) {
        const backlinks = findBacklinks(wikiPath, page.relPath);
        // Index and log don't count as backlinks
        if (backlinks.length === 0 && !page.relPath.includes("index.md")) {
          orphanPages.push(page.title);
        }
      }
      if (orphanPages.length > 0) {
        issues.push(
          `**Orphan pages (no inbound links):** ${orphanPages.length}`,
          ...orphanPages.map((p) => `  - ${p}`),
        );
      }

      // 2. Stale pages (>90 days since update)
      const staleThreshold = new Date();
      staleThreshold.setDate(staleThreshold.getDate() - 90);
      const stalePages = allPages.filter((p) => {
        if (!p.updated || p.updated === "unknown") return false;
        try {
          return new Date(p.updated) < staleThreshold;
        } catch {
          return false;
        }
      });
      if (stalePages.length > 0) {
        warnings.push(
          `**Stale pages (not updated in 90+ days):** ${stalePages.length}`,
          ...stalePages.map((p) => `  - ${p.title} (last: ${p.updated})`),
        );
      }

      // 3. Thin pages (body < 50 chars)
      const thinPages = allPages.filter((p) => {
        try {
          const content = fs.readFileSync(
            path.join(wikiPath, p.relPath),
            "utf-8",
          );
          const [_, body] = parseFrontmatter(content);
          return body.trim().length < 50;
        } catch {
          return false;
        }
      });
      if (thinPages.length > 0) {
        warnings.push(
          `**Thin pages (minimal content):** ${thinPages.length}`,
          ...thinPages.map((p) => `  - ${p.title}`),
        );
      }

      // 4. Broken wikilinks
      const brokenLinks: string[] = [];
      const allPageNames = new Set(
        allPages.map((p) => p.relPath.replace(/\.md$/, "")),
      );
      for (const page of allPages) {
        try {
          const content = fs.readFileSync(
            path.join(wikiPath, p.relPath),
            "utf-8",
          );
          const links = extractWikilinks(content);
          for (const link of links) {
            // Skip external links and anchor-only links
            if (link.target.includes("://")) continue;
            if (!link.target || link.target.startsWith("#")) continue;

            // Try exact match, then with concepts/ prefix
            const matches =
              allPageNames.has(link.target) ||
              allPageNames.has(`concepts/${link.target}`) ||
              allPageNames.has(`projects/${link.target}`) ||
              allPageNames.has(`derived/${link.target}`) ||
              // Also try slugified version
              [...allPageNames].some(
                (n) =>
                  n.replace(/\.md$/, "").split("/").pop() === slugify(link.target),
              );

            if (!matches) {
              brokenLinks.push(
                `${page.title} → [[${link.target}]]`,
              );
            }
          }
        } catch {
          // skip
        }
      }
      if (brokenLinks.length > 0) {
        issues.push(
          `**Broken wikilinks:** ${brokenLinks.length}`,
          ...brokenLinks.slice(0, 15).map((l) => `  - ${l}`),
        );
        if (brokenLinks.length > 15) {
          issues.push(`  - ... and ${brokenLinks.length - 15} more`);
        }
      }

      // Summary
      const stats = [
        `**Wiki Stats:**`,
        `  - Concepts: ${listPages(wikiPath, "concepts").length}`,
        `  - Projects: ${listPages(wikiPath, "projects").length}`,
        `  - Derived: ${listPages(wikiPath, "derived").length}`,
        `  - Total pages: ${allPages.length}`,
        `  - Wiki path: \`${wikiPath}\``,
      ];

      // Build output
      const output: string[] = [];
      output.push(...stats, "");

      if (issues.length > 0) {
        output.push("## Issues", "");
        output.push(...issues, "");
      }

      if (warnings.length > 0) {
        output.push("## Warnings", "");
        output.push(...warnings, "");
      }

      if (issues.length === 0 && warnings.length === 0) {
        output.push("✅ Wiki is healthy! No issues found.");
      }

      updateIndex(wikiPath);
      appendLog(
        wikiPath,
        "lint",
        `Issues: ${issues.length > 0 ? issues[0].split(":")[1]?.trim() || "found" : "none"}. ` +
          `Warnings: ${warnings.length > 0 ? warnings[0].split(":")[1]?.trim() || "found" : "none"}.`,
      );

      return {
        content: [
          {
            type: "text",
            text: output.join("\n"),
          },
        ],
        details: {
          totalPages: allPages.length,
          orphans: orphanPages.length,
          stale: stalePages.length,
          thin: thinPages.length,
          brokenLinks: brokenLinks.length,
          issues: issues.length > 0,
          warnings: warnings.length > 0,
        },
      };
    },
  });

  // ── /wiki command ──────────────────────────────────────────

  pi.registerCommand("wiki", {
    description: "Show wiki status and statistics",
    handler: async (_args, ctx) => {
      const concepts = listPages(wikiPath, "concepts");
      const projects = listPages(wikiPath, "projects");
      const derived = listPages(wikiPath, "derived");
      const total = concepts.length + projects.length + derived.length;

      const recentPages = [...concepts, ...projects, ...derived]
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .slice(0, 8);

      let output = "";

      if (ctx.mode === "tui") {
        // Rich terminal output
        output =
          `\n📚 LLM Wiki — ${wikiPath}\n\n` +
          `   Concepts: ${concepts.length}\n` +
          `   Projects: ${projects.length}\n` +
          `   Derived:  ${derived.length}\n` +
          `   Total:    ${total}\n\n` +
          (recentPages.length > 0
            ? `Recently updated:\n${recentPages.map((p) => `   - ${p.title} (${p.updated})`).join("\n")}\n\n`
            : "") +
          `Tools: wiki_ingest, wiki_query, wiki_search, wiki_link, wiki_lint\n` +
          `Schema: ${path.join(wikiPath, "_schema.md")}\n` +
          `Open in Obsidian: open "${wikiPath}" as a vault\n`;
      } else {
        // Plain output for RPC/print mode
        output = JSON.stringify({
          wikiPath,
          concepts: concepts.length,
          projects: projects.length,
          derived: derived.length,
          total,
          recent: recentPages.map((p) => ({
            title: p.title,
            type: p.type,
            updated: p.updated,
          })),
        });
      }

      ctx.ui.notify(`Wiki: ${total} pages (${concepts.length} concepts)`, "info");
      if (ctx.mode !== "tui") {
        process.stdout.write(output + "\n");
      }
      return;
    },
  });
}
