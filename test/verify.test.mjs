import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));
const baseURL = "http://127.0.0.1:3425/v1";
const directURL = "http://127.0.0.1:3426/v1";
const stamp = "20261214T003000";
const suggested = { supported: true, structured_output: "prompt", verified_at: "2026-12-14", notes: ["case 8 failed"] };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "magpie CLI "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "upstream");
  const dataRoot = path.join(root, "custom data");
  const template = path.join(dataRoot, "providers", "magpie.json");
  const reports = path.join(dataRoot, "provider-matrix", "magpie");
  const original = JSON.stringify({
    id: "magpie", name: "Magpie", env_key: "MAGPIE_API_KEY", base_url: baseURL, default_model: "model-a",
    direct: { base_url: directURL, supported: true, structured_output: "server_schema" },
  });
  fs.mkdirSync(path.dirname(template), { recursive: true });
  fs.writeFileSync(template, original);
  const historical = path.join(reports, stamp);
  fs.mkdirSync(historical, { recursive: true });
  fs.writeFileSync(path.join(historical, "results.json"), JSON.stringify({
    provider: "magpie", model: "model-a", base_url: directURL, protocol: "chat_completions",
    tally: { pass: 1 }, cases: [{ no: 8, verdict: "pass" }],
    suggestion: { ...suggested, supported: true, structured_output: "server_schema" },
  }));
  const src = path.join(repo, "orchestrator", "src");
  fs.mkdirSync(path.join(src, "finance"), { recursive: true });
  fs.mkdirSync(path.join(repo, "orchestrator", "node_modules"));
  fs.writeFileSync(path.join(repo, "package.json"), '{"type":"module"}');
  fs.writeFileSync(path.join(src, "providers.ts"), "");
  fs.writeFileSync(path.join(src, "finance", "provider_matrix.ts"), `
    import fs from "node:fs";
    import path from "node:path";
    const args = process.argv.slice(2);
    const value = (key) => args[args.indexOf(key) + 1];
    const mode = fs.readFileSync("mode.txt", "utf8");
    if (process.env.UNRELATED_TOKEN || process.env.MAGPIE_API_KEY !== "fixture-local") process.exit(5);
    if (mode === "fatal") process.exit(1);
    if (mode === "usage") process.exit(2);
    const root = process.env.VRA_DATA_ROOT;
    const template = JSON.parse(fs.readFileSync(path.join(root, "providers", "magpie.json"), "utf8"));
    const dir = path.join(root, "provider-matrix", "magpie", "${stamp}");
    const report = {
      provider: mode === "provider" ? "other" : value("--provider"),
      model: mode === "model" ? "model-a" : value("--model"),
      base_url: mode === "endpoint" ? template.base_url : template.direct.base_url,
      protocol: "chat_completions", tally: { fail: 1, pass: 6 },
      cases: mode === "missing-case" ? [] : [1, 2, 3, 5, 7, 8, 9].map((no) => ({
        no, name: "case " + no, verdict: no === 8 ? "fail" : "pass", detail: "fixture",
      })),
      suggestion: ${JSON.stringify(suggested)},
    };
    if (mode === "incomplete") delete report.suggestion;
    if (mode === "tally") report.tally = { pass: 1 };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(report));
    if (mode === "invalid-json") fs.writeFileSync(path.join(dir, "results.json"), "{");
    process.exit(mode === "fatal-with-report" ? 1 : 2);
  `);
  const run = (mode, ...flags) => {
    fs.writeFileSync(path.join(repo, "mode.txt"), mode);
    return spawnSync(process.execPath, [
      cli, "verify", "--repo", repo, "--data-root", dataRoot, "--model", "model-b",
      "--tests", mode === "subset" ? "8" : "1,2,3,5,7,8,9", ...flags,
    ], {
      env: { ...process.env, VRA_DATA_ROOT: path.join(root, "wrong root"), MAGPIE_API_KEY: "fixture-local", UNRELATED_TOKEN: "omit" },
      encoding: "utf8", timeout: 10_000,
    });
  };
  return { template, reports, original, dataRoot, run };
}

for (const mode of ["fatal", "usage", "fatal-with-report", "incomplete", "missing-case", "tally", "provider", "model", "endpoint", "invalid-json"]) {
  test(`verify --write rejects ${mode} without reusing an old report`, (t) => {
    const { template, reports, original, dataRoot, run } = fixture(t);
    const result = run(mode, "--write");
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, /合计|已写回/);
    assert.equal(fs.readFileSync(template, "utf8"), original);
    assert.deepEqual(fs.readdirSync(reports), [stamp]);
    assert.deepEqual(fs.readdirSync(dataRoot).sort(), ["provider-matrix", "providers"]);
  });
}

test("verify --write accepts a complete exit-2 report for the explicit data root and effective endpoint", (t) => {
  const { template, reports, dataRoot, run } = fixture(t);
  const result = run("complete", "--write");
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /合计 失败 1/);
  const updated = JSON.parse(fs.readFileSync(template, "utf8"));
  assert.equal(updated.base_url, baseURL);
  assert.deepEqual(updated.direct, { ...suggested, base_url: directURL, default_model: "model-b" });
  const [fresh] = fs.readdirSync(reports).filter((name) => name !== stamp);
  assert.equal(fs.readdirSync(reports).length, 2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(reports, fresh, "results.json"), "utf8")).model, "model-b");
  assert.equal(JSON.parse(fs.readFileSync(path.join(reports, stamp, "results.json"), "utf8")).model, "model-a");
  assert.deepEqual(fs.readdirSync(dataRoot).sort(), ["provider-matrix", "providers"]);
});

test("verify without --write saves separate reports even for identical upstream timestamps", (t) => {
  const { template, reports, original, run } = fixture(t);
  for (let i = 0; i < 2; i++) {
    const result = run("complete");
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  assert.equal(fs.readFileSync(template, "utf8"), original);
  assert.equal(fs.readdirSync(reports).length, 3);
});

test("verify --dry-run --write neither runs the matrix nor changes the template", (t) => {
  const { template, reports, original, run } = fixture(t);
  const result = run("fatal", "--dry-run", "--write");
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /dry-run/);
  assert.equal(fs.readFileSync(template, "utf8"), original);
  assert.deepEqual(fs.readdirSync(reports), [stamp]);
});

test("verify --write refuses a spot check before spawning or writing", (t) => {
  const { template, reports, original, run } = fixture(t);
  const result = run("subset", "--write");
  assert.ifError(result.error);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /1,2,3,5,7,8,9/);
  assert.equal(fs.readFileSync(template, "utf8"), original);
  assert.deepEqual(fs.readdirSync(reports), [stamp]);
});
