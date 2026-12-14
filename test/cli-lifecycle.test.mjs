import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { readTemplate, templatePath, writeVerifiedTemplate } from "../lib/install.mjs";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "magpie lifecycle "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "host");
  const data = path.join(repo, "configured data");
  const src = path.join(repo, "orchestrator", "src");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "providers.ts"), "");
  fs.writeFileSync(path.join(repo, "vibe-research.config.json"), JSON.stringify({ paths: { data_root: "configured data" } }));
  const env = { ...process.env, MAGPIE_API_KEY: "fixture-key" };
  delete env.VRA_DATA_ROOT;

  async function run(...args) {
    try {
      const result = await exec(process.execPath, [cli, ...args, "--repo", repo], { env, cwd: root, timeout: 12_000 });
      return { ...result, code: 0 };
    } catch (error) {
      if (typeof error.code !== "number") throw error;
      return error;
    }
  }
  return { repo, root, data, file: templatePath(data), env, run };
}

async function gateway(t, status = 200) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization });
    if (status === 302 && req.url !== "/other") {
      res.writeHead(status, { Location: "/other" }).end();
    } else {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "model-a" }, { id: "auto/default" }, { id: "model-a" }] }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return { url: "http://127.0.0.1:" + server.address().port + "/v1", requests, server };
}

test("install --no-ui, doctor, models and uninstall share the same configured data root", async (t) => {
  const { file, data, run } = fixture(t);
  const { url, requests } = await gateway(t);
  const install = ["install", "--base-url", url, "--no-ui"];
  assert.equal((await run(...install, "--dry-run")).code, 0);
  assert.equal(fs.existsSync(data), false);
  const result = await run(...install);
  assert.equal(result.code, 0, result.stderr);
  const raw = fs.readFileSync(file, "utf8");
  assert.equal(JSON.parse(raw).default_model, "auto/default");
  assert.doesNotMatch(raw + result.stdout + result.stderr, /fixture-key/);
  assert.equal(requests[1].auth, "Bearer fixture-key");
  const doctor = await run("doctor", "--key", "explicit-key");
  assert.equal(doctor.code, 0, doctor.stderr);
  assert.match(doctor.stdout, /2 个不同模型/);
  assert.equal(requests.at(-1).auth, "Bearer explicit-key");
  assert.equal((await run("models")).code, 2);
  assert.equal(requests.length, 3);
  assert.equal((await run("uninstall", "--dry-run")).code, 0);
  assert.equal(fs.readFileSync(file, "utf8"), raw);
  assert.equal((await run("uninstall")).code, 0);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
  assert.equal((await run("uninstall")).code, 0);
});

test("VRA_DATA_ROOT is relative to the repo, --data-root is relative to cwd", async (t) => {
  const { root, repo, env, run } = fixture(t);
  const { url } = await gateway(t);
  env.VRA_DATA_ROOT = "env data";
  const args = ["install", "--no-ui", "--base-url", url];
  assert.equal((await run(...args)).code, 0);
  assert.ok(fs.existsSync(templatePath(path.join(repo, "env data"))));
  assert.equal((await run(...args, "--data-root", "custom")).code, 0);
  assert.ok(fs.existsSync(templatePath(path.join(root, "custom"))));
});

test("reinstall retains an explicit model and only keeps verification for the same endpoint/model", async (t) => {
  const { file, data, run } = fixture(t);
  const { url } = await gateway(t);
  const args = ["install", "--no-ui"];
  assert.equal((await run(...args, "--base-url", url, "--model", "model-a")).code, 0);
  const raw = fs.readFileSync(file, "utf8");
  const direct = { supported: true, structured_output: "prompt", base_url: url, default_model: "model-a" };
  writeVerifiedTemplate(data, raw, { ...JSON.parse(raw), direct });
  assert.equal((await run(...args)).code, 0);
  const same = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(same.direct, direct);
  assert.equal(same.default_model, "model-a");
  assert.equal((await run(...args, "--base-url", url + "/changed")).code, 0);
  const updated = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(updated.direct, undefined);
  assert.equal(updated.default_model, "auto/default");
  assert.equal((await run("uninstall")).code, 0);
});

test("doctor validates the template and both URLs before probing or logging", async (t) => {
  const { file, run } = fixture(t);
  const { url, requests } = await gateway(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const invalid of [
    { id: "other" }, { env_key: "OTHER_KEY" }, { base_url: url + "?token=private-value" },
    { direct: { supported: true, structured_output: "prompt", base_url: "http://gateway.invalid/v1" } },
  ]) {
    fs.writeFileSync(file, JSON.stringify({ ...readTemplate(), base_url: url, ...invalid }));
    const result = await run("doctor");
    assert.equal(result.code, 2);
    assert.doesNotMatch(result.stdout + result.stderr, /private-value|fixture-key/);
  }
  assert.equal(requests.length, 0);
});

test("no redirect follow and no fallback install on an HTTP error", async (t) => {
  const { file, run } = fixture(t);
  const { url, requests } = await gateway(t, 302);
  const result = await run("install", "--no-ui", "--base-url", url);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /302/);
  assert.equal(requests.length, 1);
  assert.equal(fs.existsSync(file), false);
});

test("an unavailable local gateway allows offline install but never erases the selected model", async (t) => {
  const { file, run } = fixture(t);
  const { url, server } = await gateway(t);
  server.close();
  await once(server, "close");
  const args = ["install", "--no-ui"];
  assert.equal((await run(...args, "--base-url", url, "--model", "offline")).code, 0);
  assert.equal((await run(...args)).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).default_model, "offline");
});

test("unmanaged templates and user edits are preserved; invalid input does not cause a probe", async (t) => {
  const { file, run } = fixture(t);
  const { url, requests } = await gateway(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const raw = JSON.stringify({ ...readTemplate(), base_url: url });
  fs.writeFileSync(file, raw);
  assert.equal((await run("install", "--no-ui")).code, 2);
  assert.equal((await run("uninstall")).code, 2);
  assert.equal(requests.length, 0);
  assert.equal(fs.readFileSync(file, "utf8"), raw);
  fs.unlinkSync(file);
  assert.equal((await run("install", "--no-ui", "--base-url", url)).code, 0);
  fs.appendFileSync(file, "\n");
  const edited = fs.readFileSync(file, "utf8");
  assert.equal((await run("uninstall")).code, 2);
  assert.equal(fs.readFileSync(file, "utf8"), edited);
});

test("missing frontend files abort install before writing a template", async (t) => {
  const { run, file } = fixture(t);
  const { url } = await gateway(t);
  assert.equal((await run("install", "--base-url", url)).code, 2);
  assert.equal(fs.existsSync(file), false);
});

test("bare options, unsupported flags and boolean values never silently fall back", async (t) => {
  const { file, run } = fixture(t);
  const { url, requests } = await gateway(t);
  for (const flags of [
    ["--key"], ["--model"], ["--data-root"], ["--model="], ["--no-ui=false"], ["--write"], ["--dry-ru"],
  ]) {
    const result = await run("install", "--base-url", url, ...flags);
    assert.equal(result.code, 2, result.stdout + result.stderr);
  }
  assert.equal(requests.length, 0);
  assert.equal(fs.existsSync(file), false);
});

test("a damaged existing UI blocks partial changes including --no-ui and uninstall", async (t) => {
  const { file, repo, run } = fixture(t);
  const { url, requests } = await gateway(t);
  const args = ["install", "--base-url", url, "--no-ui"];
  assert.equal((await run(...args)).code, 0);
  const original = fs.readFileSync(file, "utf8");
  const dir = path.join(repo, "desktop", "src", "verticals", "finance", "lib");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "ai-models.ts"), "// magpie-plugin:begin\n");
  assert.equal((await run(...args, "--model", "model-a")).code, 2);
  assert.equal((await run("uninstall")).code, 2);
  assert.equal(requests.length, 1);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});
