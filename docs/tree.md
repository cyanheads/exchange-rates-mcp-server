# exchange-rates-mcp-server - Directory Structure

Generated on: 2026-12-25 09:12:20

```text
exchange-rates-mcp-server/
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
│   ├── 0.4.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   ├── 0.7.x/
│   ├── 0.8.x/
│   └── template.md
├── docs/
│   ├── design.md
│   └── idea.md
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
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── exchange-rates-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   │       └── index.ts
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       ├── fx-currencies.resource.ts
│   │   │       ├── fx-rates-latest.resource.ts
│   │   │       └── index.ts
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── fx-convert-currency.tool.ts
│   │       │   ├── fx-dataframe-describe.tool.ts
│   │       │   ├── fx-dataframe-drop.tool.ts
│   │       │   ├── fx-dataframe-query.tool.ts
│   │       │   ├── fx-get-rate.tool.ts
│   │       │   ├── fx-get-rates.tool.ts
│   │       │   ├── fx-get-timeseries.tool.ts
│   │       │   ├── fx-list-currencies.tool.ts
│   │       │   └── index.ts
│   │       ├── date-snap.ts
│   │       └── statutory-rate-output.ts
│   ├── services/
│   │   ├── canvas/
│   │   │   └── canvas-accessor.ts
│   │   └── frankfurter/
│   │       ├── currency-metadata.ts
│   │       ├── errors.ts
│   │       ├── frankfurter-service.ts
│   │       ├── redenomination.ts
│   │       ├── statutory-euro-rates.ts
│   │       └── types.ts
│   ├── utils/
│   │   └── escape-markdown-table-cell.ts
│   └── index.ts
├── tests/
│   ├── prompts/
│   ├── resources/
│   │   ├── fx-currencies.resource.test.ts
│   │   └── fx-rates-latest.resource.test.ts
│   ├── scripts/
│   │   └── clean-mcpb.test.ts
│   ├── services/
│   │   ├── frankfurter-cancellation.test.ts
│   │   ├── frankfurter-errors.test.ts
│   │   ├── frankfurter-metadata.test.ts
│   │   ├── frankfurter-service.test.ts
│   │   └── server-config.test.ts
│   ├── tools/
│   │   ├── canvas-id-input.test.ts
│   │   ├── fx-batch-observations.test.ts
│   │   ├── fx-cancellation.test.ts
│   │   ├── fx-convert-currency.tool.test.ts
│   │   ├── fx-dataframe-describe.tool.test.ts
│   │   ├── fx-dataframe-drop.tool.test.ts
│   │   ├── fx-dataframe-query.tool.test.ts
│   │   ├── fx-drop-startup.test.ts
│   │   ├── fx-get-rate.tool.test.ts
│   │   ├── fx-get-rates.tool.test.ts
│   │   ├── fx-get-timeseries.canvas.test.ts
│   │   ├── fx-get-timeseries.tool.test.ts
│   │   ├── fx-historical-notices.test.ts
│   │   ├── fx-list-currencies.tool.test.ts
│   │   ├── fx-recovery-hints.test.ts
│   │   ├── fx-statutory-rates.test.ts
│   │   ├── fx-tool-annotations.test.ts
│   │   ├── fx-tool-contracts.test.ts
│   │   └── strict-inputs.test.ts
│   └── utils/
│       └── escape-markdown-table-cell.test.ts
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
├── CITATION.cff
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
