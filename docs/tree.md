# brazil-legislation-mcp-server - Directory Structure

Generated on: 2026-12-28 03:26:06

```text
brazil-legislation-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── brazil-legislation-guide/
│       └── SKILL.md
├── src/
│   ├── domain/
│   │   ├── changes/
│   │   │   ├── change-graph.ts
│   │   │   └── filter-labels.ts
│   │   └── citations/
│   │       ├── provision.ts
│   │       └── resolve.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── get-changes.tool.ts
│   │       │   ├── get-norm.tool.ts
│   │       │   ├── get-text.tool.ts
│   │       │   ├── list-reference.tool.ts
│   │       │   ├── lookup-citation.tool.ts
│   │       │   └── search-norms.tool.ts
│   │       └── contracts.ts
│   ├── services/
│   │   ├── lexml/
│   │   │   ├── bibliography.ts
│   │   │   └── ficha.ts
│   │   ├── mirror/
│   │   │   ├── compile-search-query.ts
│   │   │   ├── data-dir.ts
│   │   │   ├── fold-search-text.ts
│   │   │   ├── lifecycle.ts
│   │   │   ├── mirror.ts
│   │   │   ├── portuguese-number-variant.ts
│   │   │   ├── project-ementa.ts
│   │   │   ├── reference.ts
│   │   │   ├── schema.ts
│   │   │   ├── sqlite-store.ts
│   │   │   └── year-cursor.ts
│   │   ├── senado/
│   │   │   ├── decode.ts
│   │   │   ├── metadata-cache.ts
│   │   │   ├── mp-reissue.ts
│   │   │   ├── norm-metadata.ts
│   │   │   ├── norm-record.ts
│   │   │   ├── provision-refs.ts
│   │   │   ├── reference-bundle.ts
│   │   │   ├── reference.ts
│   │   │   ├── request.ts
│   │   │   ├── senado-service.ts
│   │   │   └── types.ts
│   │   └── text/
│   │       ├── dated-evidence.ts
│   │       ├── dated-text.ts
│   │       ├── normas-record.ts
│   │       ├── parse-text.ts
│   │       ├── planalto.ts
│   │       └── text-service.ts
│   ├── index.ts
│   └── mirror-cli.ts
├── tests/
│   ├── domain/
│   │   ├── changes/
│   │   │   └── change-graph.test.ts
│   │   └── citations/
│   │       ├── grouped-citation.test.ts
│   │       └── provision.test.ts
│   ├── fuzz/
│   ├── helpers/
│   │   └── cpu-timing.ts
│   ├── integration/
│   ├── prompts/
│   ├── resources/
│   ├── services/
│   │   ├── lexml/
│   │   │   ├── bibliography.ts
│   │   │   ├── ficha.test.ts
│   │   │   └── pacing.test.ts
│   │   ├── mirror/
│   │   │   ├── mirror.test.ts
│   │   │   └── reference.test.ts
│   │   ├── senado/
│   │   │   ├── provision-refs.test.ts
│   │   │   └── senado-service.test.ts
│   │   └── text/
│   │       ├── annex-evidence.test.ts
│   │       ├── dated-text.test.ts
│   │       ├── parse-text.test.ts
│   │       ├── planalto-identity.test.ts
│   │       ├── provenance.test.ts
│   │       └── text-service.test.ts
│   ├── smoke/
│   └── tools/
│       ├── citation-lookup.test.ts
│       ├── dated-text.test.ts
│       ├── get-changes.test.ts
│       ├── legislation-contract.test.ts
│       ├── list-reference.test.ts
│       ├── publication-selection.test.ts
│       └── search-norms.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
