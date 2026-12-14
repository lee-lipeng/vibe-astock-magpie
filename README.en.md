# vibe-astock-magpie

Connect a local [magpie](https://github.com/yetone/magpie) gateway to
[Vibe AStock](https://github.com/simonlin1212/vibe-astock).

**Manual setup needs no plugin.** In *Connect AI → API → Other OpenAI-compatible endpoint*, enter the gateway URL (default `http://127.0.0.1:3425/v1`), a real model ID and the gateway's own key (local default `magpie`). Never use another provider's API key.

The optional CLI adds gateway models to the picker in a Vibe AStock source checkout.

![A magpie model selected in Connect AI](https://raw.githubusercontent.com/lee-lipeng/vibe-astock-magpie/main/docs/settings-dropdown.png)

## CLI requirements

- Node.js ≥ 22.18
- Vibe AStock v2.1.x from source (the portable build ships a prebuilt `desktop/dist`, which cannot take the patch)
- magpie running, default `127.0.0.1:3425`

## Install

```sh
npx vibe-astock-magpie install                        # inside the Vibe AStock checkout
npx vibe-astock-magpie install --repo /path/to/vibe-astock
npx vibe-astock-magpie install --repo /path/to/vibe-astock --no-ui   # template only
```

These commands use the published npm version. To test this branch, run `node bin/cli.mjs install --repo <path>` from this clone, and use the same entry point for other commands.

The installer writes `<dataRoot>/providers/magpie.json` and patches three source files. Automatic selection prefers an `auto/*` routing group; use `--model` to specify a model. For the template alone, use `--no-ui`.

Restart Vibe AStock and pick a `Magpie · …` entry in *Connect AI → API*. **Check the URL and gateway key** before clicking *Test and save*: it sends a real request. Switching services or editing the address may require re-entering the gateway key.

After adding models, run `npx vibe-astock-magpie models` and reload. It refreshes an existing picker only and does not add UI patches to a template-only install. To change gateways, run `install --base-url <url>`, then a full `verify --write` against the new configuration.

## Commands

```
install    template + model list + patches (idempotent)
models     refresh the model list only
uninstall  remove an unchanged, managed template and revert the source patches
verify     run Vibe AStock's own capability matrix; --write stores the result
doctor     check repo, template, gateway, model count, patch state
```

Shared options: `--repo`, `--data-root`, `--dry-run`. `verify` also takes `--tests`, `--model`, `--write`.

- Data root precedence: `--data-root` (relative to the working directory), `VRA_DATA_ROOT`, `paths.data_root` in `vibe-research.config.json`, then `<repo>/.local`. Relative environment and config paths resolve from the Vibe AStock checkout.
- Gateway key precedence: `--key`, `MAGPIE_API_KEY`, then `magpie`. Prefer the environment variable for a real gateway key to keep it out of shell history. Check the destination and never substitute a cloud provider key.
- `verify` runs the target checkout's own matrix script and can incur model charges. Only use a trusted checkout. For spot checks, run `verify --tests 1,8` without `--write`. Write-back requires at least cases 1, 2, 3, 5, 7, 8 and 9 and a complete report from this run matching the model and endpoint. A failed case can still produce a valid report.
- Exit codes: 0 completed, 2 precondition missing, 1 execution error.

## Measured

2026-11-13, `auto/glm-5.3-flash`, Vibe AStock v2.1.6 — 8 of 10:

| # | Case | Result |
|---|---|---|
| 1 | single text turn | pass |
| 2 | one tool call | pass |
| 3 | three chained tool calls | pass |
| 4 | parallel tool calls | pass |
| 5 | recovery after a failing tool | pass |
| 6 | long output | pass |
| 7 | tool-free JSON closing turn | pass |
| 8 | server-side JSON Schema | fail — structured output falls back to the prompt |
| 9 | multi-turn context | pass |
| 10 | image input | timeout after 180 s |

Other models may differ; rerun `verify --write`.

## What it touches

- `<dataRoot>/providers/magpie.json` — a provider template, which the product already supports
- `desktop/src/verticals/finance/lib/ai-models.ts` — the model list between `// magpie-plugin:begin/end`
- `ai-models.ts`, `aiConnection.ts`, `Settings.tsx` — marked edits for provider types, endpoint, model presets, source label and credential changes

The template stores the name `MAGPIE_API_KEY`, not the key. The settings screen uses the product's existing storage mechanism. `<dataRoot>/providers/.magpie-install.sha256` records the managed template digest.

**Upgrades and uninstall:** Back up the template and your source edits first. If ownership cannot be verified for an older or edited template, move `magpie.json` and any existing `.magpie-install.sha256` to a safe backup location before reinstalling and verifying. Do not delete it outright. If patch markers are damaged or the host layout changed, inspect the diff instead of forcing an overwrite.

## Limits

- The picker does not follow magpie by itself — run `models` after adding models
- The model measured above timed out on image input and failed server-side JSON Schema. Other models may differ.
- A remote magpie needs an https hostname (only `https` and `localhost / 127.0.0.1 / [::1]` are allowed)

## The magpie page plugin

`magpie-page/` is a page for magpie's Plugins tab: it shows what to paste, with copy buttons. It uses the host-provided `_magpie/bridge.js` for the handshake and language changes without reading accounts or models. Installing the page does not install the CLI.

![The Vibe AStock page inside magpie](https://raw.githubusercontent.com/lee-lipeng/vibe-astock-magpie/main/docs/magpie-page.png)

```sh
magpie plugin add ./magpie-page
magpie plugin add @lee-lipeng/page-vibe-astock   # once published
```

## Development

```sh
npm test                                              # CLI tests, no live gateway needed
bun test ./magpie-page/vibe-astock.test.mjs           # page and copy interactions
# Optional: requires Git, tar and a trusted official v2.1.x checkout with orchestrator dependencies installed.
# Uses a disposable archive and a loopback gateway stub, not a live model.
npm run test:upstream -- /path/to/vibe-astock

node bin/cli.mjs doctor --repo /path/to/vibe-astock
node bin/cli.mjs install --repo /path/to/vibe-astock --dry-run
```

Publishing steps: [PUBLISH.md](PUBLISH.md).

## License

MIT. Not affiliated with Vibe AStock (Apache-2.0) or magpie (MIT).
