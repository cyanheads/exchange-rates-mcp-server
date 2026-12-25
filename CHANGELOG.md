# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.8.1](changelog/0.8.x/0.8.1.md) — 2026-12-25

Adds calendar period summaries (summarize_by) to fx_get_timeseries, partial symbol results to fx_get_rates, Frankfurter v1 response validation and range filtering, opt-in usage reports, and canvas/date fixes on mcp-ts-core 0.13.27.

## [0.8.0](changelog/0.8.x/0.8.0.md) — 2026-11-27 · ⚠️ Breaking

Convert former euro-area currencies at statutory rates from each adoption date.

## [0.7.0](changelog/0.7.x/0.7.0.md) — 2026-11-16 · ⚠️ Breaking

fx_get_timeseries stages short series with stage: true, fx_list_currencies flags retired codes, and upstream_no_data names a currency's coverage bounds. fx_dataframe_query now refuses every pragma_* table function.

## [0.6.0](changelog/0.6.x/0.6.0.md) — 2026-11-02 · ⚠️ Breaking

Historical FX coverage and analysis.

## [0.5.1](changelog/0.5.x/0.5.1.md) — 2026-10-24

Precise FX rates and complete historical time-series results.

## [0.5.0](changelog/0.5.x/0.5.0.md) — 2026-10-20 · ⚠️ Breaking

Cancellable FX requests, currency aliases, and canvas lifecycle fixes.

## [0.4.2](changelog/0.4.x/0.4.2.md) — 2026-10-04

Adopts mcp-ts-core 0.13.11: tool errors carry a request ID and their declared recovery hint, multi-arch image builds stop running Bun under emulation, and a spilled fx_get_timeseries series always stages rate as DOUBLE.

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-09-19 · 🛡️ Security

Adopts mcp-ts-core 0.13.6: declares stateless session mode in source, validates canvas_id inputs against the minted shape at argument validation, and stops putting the upstream Frankfurter request URL — which carried caller currency codes/dates plus the configured API host — on client-facing error data.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-09-12 · ⚠️ Breaking

fx_get_timeseries pages inline results at 500 publication days and fx_dataframe_query defaults row_limit to 150 (max 10,000) — both breaking; spilled fx_get_timeseries responses name both dataframe tools, and query results escape Markdown table cells.

## [0.3.2](changelog/0.3.x/0.3.2.md) — 2026-09-12

fx_get_rates gains date_snapped and openWorldHint: true; unsupported_currency errors across the rate tools and the rates-latest resource now list the accepted ECB code set.

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-08-24

Restores the published container image: the Docker build stage compiles natively instead of under QEMU emulation, where Bun 1.4.0 aborts. No image was published for 0.3.0 — pull 0.3.1.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-08-24 · ⚠️ Breaking

Adds the opt-in fx_dataframe_drop tool and moves to @cyanheads/mcp-ts-core 0.12.3, whose SDK v2 wire tightening rejects an undeclared tool argument by name instead of silently stripping it.

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-07-31

Production Docker image installs its own dependencies instead of inheriting the build stage's devDependencies; drops the unused native-build toolchain

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-07-31 · ⚠️ Breaking

fx_convert_currency.amount rejects non-positive values; fx_get_timeseries clips to the requested range and handles same-currency pairs; DataCanvas tools gated off when unconfigured; mcp-ts-core ^0.11.0

## [0.1.5](changelog/0.1.x/0.1.5.md) — 2026-06-20

Adopt @cyanheads/mcp-ts-core ^0.10.9; DataCanvas describe() filter and SQL-gate fixes reach fx_dataframe_* tools; new check-dependency-specifiers devcheck step + plugin-manifest packaging checks

## [0.1.4](changelog/0.1.x/0.1.4.md) — 2026-06-12

Adopt @cyanheads/mcp-ts-core ^0.10.6; input-validation errors now classify as ValidationError (-32007); fx_dataframe_query gains a truncated output field; MCPB bundle now strips dependency-shipped agent docs

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-06-06

Unsupported currency returns InvalidParams (-32602) in fx://rates/latest/{base}; cleaned audience-aware phrasing from fx_convert_currency and fx://currencies

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-06-06

Public hosted endpoint — exchange-rates.caseyjhand.com/mcp added to server.json remotes and README

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-06-05 · 🛡️ Security

Initial public release — 7 tools and 2 resources over the Frankfurter ECB FX API with DataCanvas SQL support and input injection hardening
