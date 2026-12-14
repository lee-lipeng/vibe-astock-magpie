import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Run with an official Vibe AStock source checkout whose orchestrator dependencies are installed.
const upstreamArg = process.argv[2];
assert.ok(upstreamArg, "usage: npm run test:upstream -- /path/to/vibe-astock");
const upstream = path.resolve(upstreamArg);
const deps = path.join(upstream, "orchestrator/node_modules");
const desktopDeps = path.join(upstream, "desktop/node_modules");
const desktopTypecheck = fs.existsSync(path.join(desktopDeps, "typescript/bin/tsc"));
const tsc = path.join(deps, "typescript/bin/tsc");
assert.ok(fs.existsSync(tsc), "first install the Vibe AStock orchestrator dependencies");
const cli = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));
const upstreamSource = ["desktop/src/verticals/finance/lib/ai-models.ts", "desktop/src/verticals/finance/lib/aiConnection.ts", "desktop/src/verticals/finance/pages/Settings.tsx"];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-full-upstream-"));
const fixture = path.join(temp, "upstream");
const roots = ["custom-data", ".local"];
const template = path.join(fixture, roots[0], "providers/magpie.json");
const modelsFile = path.join(fixture, upstreamSource[0]);
const servers = [];
const fixtureModel = "auto/fixture";
let modelRequests = 0;
try {
  fs.mkdirSync(fixture);
  const archive = path.join(temp, "upstream.tar");
  execFileSync("git", ["-C", upstream, "archive", "--format=tar", "-o", archive, "HEAD"]);
  execFileSync("tar", ["-xf", archive, "-C", fixture]);
  fs.symlinkSync(deps, path.join(fixture, "orchestrator/node_modules"), "junction");
  if (desktopTypecheck) fs.symlinkSync(desktopDeps, path.join(fixture, "desktop/node_modules"), "junction");
  const untouched = upstreamSource.map(f => fs.readFileSync(path.join(fixture, f), "utf8"));
  const configFile = path.join(fixture, "vibe-research.config.json");
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  config.paths = { ...config.paths, data_root: roots[0] };
  fs.writeFileSync(configFile, JSON.stringify(config));

  async function gateway(ids) {
    const s = http.createServer(async (req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: ids.map((id) => ({ id })) }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        assert.equal(JSON.parse(raw).model, fixtureModel);
        modelRequests++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "fixture reply" }, finish_reason: "stop" }] }));
        return;
      }
      res.writeHead(404).end();
    });
    servers.push(s);
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    return "http://127.0.0.1:" + s.address().port + "/v1";
  }
  const models = [fixtureModel, "gpt-5.4"];
  const a = await gateway(models);
  const b = await gateway(models);
  async function run(...args) {
    const child = spawn(process.execPath, [cli, ...args, "--repo", fixture], {
      cwd: temp, env: { ...process.env, VRA_DATA_ROOT: "", MAGPIE_API_KEY: "fixture" },
      timeout: 90_000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (x) => stdout += x);
    child.stderr.on("data", (x) => stderr += x);
    const [status] = await once(child, "close");
    return { status, stdout, stderr };
  }
  const ok = (result) => assert.equal(result.status, 0, result.stdout + result.stderr);
  const fail = (result) => assert.ok(result.status !== 0, "unexpected success: "+result.stdout);
  ok(await run("install", "--base-url", a, "--no-ui"));
  assert.ok(fs.existsSync(template), "product-config data root honored");
  assert.ok(!fs.existsSync(path.join(fixture, roots[1], "providers/magpie.json")));
  const noUiRefresh = await run("models");
  // Explicit diagnostic (either safe refusal or informational no-op) is acceptable.
  assert.equal(fs.readFileSync(modelsFile, "utf8"), untouched[0], noUiRefresh.stdout);
  ok(await run("install", "--base-url", a));
  const afterA = fs.readFileSync(modelsFile, "utf8");
  ok(await run("install", "--base-url", a));
  assert.equal(fs.readFileSync(modelsFile, "utf8"), afterA, "same endpoint idempotent");
  ok(await run("models"));
  assert.equal(fs.readFileSync(modelsFile, "utf8"), afterA, "list refresh idempotent");
  const savedA = fs.readFileSync(template, "utf8");

  fail(await run("verify", "--tests", "8", "--model", fixtureModel, "--write"));
  assert.equal(modelRequests, 0);
  assert.equal(fs.readFileSync(template, "utf8"), savedA);
  ok(await run("verify", "--model", fixtureModel, "--timeout-min", "0.2", "--write"));
  const aVerified = JSON.parse(fs.readFileSync(template, "utf8"));
  assert.ok(modelRequests >= 10, "real full upstream matrix made mock requests");
  assert.equal(aVerified.direct.base_url, a);
  assert.equal(aVerified.direct.default_model, fixtureModel);
  assert.equal(aVerified.direct.supported, false, "mock compatibility failures were recorded");
  ok(await run("install", "--base-url", b));
  const afterB = fs.readFileSync(modelsFile, "utf8");
  assert.ok(!afterB.includes(a));
  assert.ok(afterB.includes(b));
  assert.equal(JSON.parse(fs.readFileSync(template, "utf8")).base_url, b);
  assert.equal(JSON.parse(fs.readFileSync(template, "utf8")).direct, undefined, "stale capabilities removed on endpoint change");
  const typecheck = desktopTypecheck
    ? [path.join(desktopDeps, "typescript/bin/tsc"), "--noEmit", "-p", path.join(fixture, "desktop/tsconfig.json")]
    : [tsc, "--noEmit", "--noResolve", "--skipLibCheck", "--target", "es2022", modelsFile];
  execFileSync(process.execPath, typecheck, { stdio: "inherit" });
  const host = await import(pathToFileURL(modelsFile));
  const magpie = host.API_MODELS.filter(x=>x.provider==="magpie");
  assert.equal(magpie.length, 2);
  assert.equal(new Set(host.API_MODELS.map(x=>x.id)).size, host.API_MODELS.length, "model picker IDs are distinct");
  const selected = magpie.find(({ id }) => id === "magpie:gpt-5.4");
  assert.ok(selected,"raw same-name model survives mapping");
  assert.equal(host.providerOfModel(selected.id),"magpie");
  assert.equal(host.apiPresetForSaved({provider:"magpie",model:"gpt-5.4"}),selected.id);
  ok(await run("uninstall"));
  assert.ok(!fs.existsSync(template));
  assert.deepEqual(upstreamSource.map(f=>fs.readFileSync(path.join(fixture,f),"utf8")),untouched);
  console.log("PASS: real upstream install, idempotence, refresh, complete-matrix handling, new endpoint rebuild, model selection/remount, and byte-exact uninstall.");
} finally {
  for (const s of servers) s.close();
  fs.rmSync(temp,{recursive:true,force:true});
}
