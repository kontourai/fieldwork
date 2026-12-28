import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { tempRoot } from "./helpers.js";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
const exec = promisify(execFile);

// A loopback-only HTTP server for the CLI's "acquire" verb: real bytes over a
// real socket, no external network. The default guarded egress policy denies
// nonstandard-port loopback origins (see @kontourai/forage's README), and the
// CLI's `acquire` command has no flag that opts a loopback origin in (unlike
// acquireFieldworkWith's injectable `acquire` parameter used in
// test/acquisition.test.ts) — so this exercises the real crawl path denying
// the request, not a successful fetch.
async function startFixtureServer(): Promise<{ origin: string; close: () => Promise<void> }> {
  const server: Server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<html><body><p>Status: Active</p></body></html>");
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => resolveListen());
  });
  const address = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

test("CLI returns a typed JSON run contract", async () => {
  const { stdout } = await exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--root", await tempRoot("cli"), "--json"]);
  const result = JSON.parse(stdout); assert.equal(result.ok, true); assert.match(result.runResource, /^fieldwork-run:v1:/);
});

test("CLI run says whether the run read its whole source, keeping ok and exit 0 for a partial run", async () => {
  const root = await tempRoot("cli-partial");
  const complete = JSON.parse((await exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--root", root, "--json"])).stdout);
  assert.equal(complete.ok, true);
  assert.equal(complete.complete, true);
  // More prepared chunks than Traverse's default ceiling of 40, so the run stops short with max-chunks.
  const sourcePath = join(root, "long.txt");
  await writeFile(sourcePath, `Status: Active\n${"filler line of text.\n".repeat(26_000)}`);
  const { stdout } = await exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", sourcePath, "--root", root, "--json"]);
  const partial = JSON.parse(stdout);
  assert.equal(partial.ok, true);
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.outcome, { status: "partial", reason: "max-chunks" });
});

test("CLI batch is complete only when every source read its whole source", async () => {
  const root = await tempRoot("cli-batch-partial");
  const longPath = join(root, "long.txt");
  // Past Traverse's default ceiling of 40 chunks, so this source stops short with max-chunks.
  await writeFile(longPath, `Status: Active\n${"filler line of text.\n".repeat(26_000)}`);
  const { stdout } = await exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--source", longPath, "--root", root, "--json"]);
  const batch = JSON.parse(stdout);
  assert.equal(batch.ok, true);
  assert.deepEqual(batch.items.map((item: { ok: boolean }) => item.ok), [true, true]);
  assert.deepEqual(batch.items.map((item: { run: { outcome: { status: string } } }) => item.run.outcome.status), ["success", "partial"]);
  assert.equal(batch.complete, false);
});

test("CLI writes a portable redacted static inspection artifact", async () => {
  const root = await tempRoot("cli-inspect");
  const { stdout } = await exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--root", root, "--json"]);
  const run = JSON.parse(stdout);
  const outputPath = join(root, "inspection.json");
  await exec(process.execPath, ["--import", "tsx", "src/cli.ts", "inspect", run.runDirectory, "--output", outputPath, "--json"]);
  const artifact = await readFile(outputPath, "utf8");
  assert.match(artifact, /ExtractionInspectorExport/);
  assert.match(artifact, /\[redacted\]/);
  assert.doesNotMatch(artifact, /Status: Active/);
});

test("CLI returns typed failure for missing arguments", async () => {
  await assert.rejects(() => exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--json"]), (error: any) => { assert.match(error.stdout, /INVALID_ARGUMENT/); return true; });
});

test("CLI accepts an explicit fixture binding without changing the task", async () => {
  const { stdout } = await exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--root", await tempRoot("cli-fixture"), "--runtime", "fixture", "--json"]);
  assert.equal(JSON.parse(stdout).ok, true);
});

test("CLI runs repeated sources as one ordered batch result", async () => {
  const root = await tempRoot("cli-batch");
  const { stdout } = await exec(process.execPath, [
    "--import", "tsx", "src/cli.ts", "run",
    "--task", "examples/generic/task.json",
    "--source", "examples/generic/source.txt",
    "--source", "examples/generic/source.txt",
    "--root", root,
    "--json",
  ]);
  const result = JSON.parse(stdout);
  assert.equal(result.ok, true);
  assert.equal(result.kind, "FieldworkBatchRunResult");
  assert.deepEqual(result.items.map((item: { id: string; ok: boolean }) => [item.id, item.ok]), [
    ["source-1", true],
    ["source-2", true],
  ]);
});

test("CLI refuses unenforceable SDK cost ceilings before reading Datum configuration", async () => {
  await assert.rejects(
    () => exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--datum-role", "extraction-default", "--max-cost-usd", "1", "--json"]),
    (error: any) => {
      const result = JSON.parse(error.stdout);
      assert.equal(result.error.code, "INVALID_ARGUMENT");
      assert.match(result.error.message, /estimated-usd-per-1k-tokens/);
      return true;
    },
  );
});

test("CLI acquire requires --url", async () => {
  await assert.rejects(
    () => exec(process.execPath, ["--import", "tsx", "src/cli.ts", "acquire", "--json"]),
    (error: any) => {
      const result = JSON.parse(error.stdout);
      assert.equal(result.error.code, "INVALID_ARGUMENT");
      // fieldwork#185: the message promised https only, while http is accepted.
      assert.equal(result.error.message, "acquire requires --url <url> (http or https)");
      return true;
    },
  );
});

test("CLI acquire runs a real forage crawl and returns a typed acquisition result", async () => {
  const fixture = await startFixtureServer();
  try {
    const { stdout } = await exec(process.execPath, [
      "--import", "tsx", "src/cli.ts", "acquire",
      "--url", `${fixture.origin}/`,
      "--snapshot-root", await tempRoot("cli-acquire-snapshots"),
      "--max-pages", "1",
      "--json",
    ]);
    const result = JSON.parse(stdout);
    // A plain http URL is accepted, as the usage text says (fieldwork#185).
    assert.equal(result.ok, true);
    assert.equal(result.kind, "FieldworkAcquisitionResult");
    // The CLI wires the real, non-injectable acquireFieldwork() (default
    // guarded egress, no loopback allowlist available from the CLI surface),
    // so the real crawl runs against our real fixture server and is denied by
    // forage's SSRF guard rather than fetching a page.
    assert.equal(result.pages.length, 0);
    assert.ok(result.warningCount >= 1);
  } finally {
    await fixture.close();
  }
});

test("CLI requires explicit prompted structured-output opt-in for OpenCode", async () => {
  await assert.rejects(
    () => exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--runtime", "opencode:zai/glm-5", "--json"]),
    (error: any) => {
      const result = JSON.parse(error.stdout);
      assert.equal(result.error.code, "FIELDWORK_ERROR");
      assert.match(result.error.message, /explicit prompted-output opt-in/);
      return true;
    },
  );
});

test("CLI rejects a non-positive-integer --max-chunks before touching the runtime", async () => {
  await assert.rejects(
    () => exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--runtime", "opencode:zai/glm-5", "--max-chunks", "0", "--json"]),
    (error: any) => {
      const result = JSON.parse(error.stdout);
      assert.equal(result.error.code, "INVALID_ARGUMENT");
      assert.match(result.error.message, /--max-chunks/);
      return true;
    },
  );
});

test("CLI default (non --json) run output is still JSON and surfaces outcome, not only the --json path", async () => {
  // fieldwork#50 background: every existing CLI assertion passed --json, so a
  // shape that only leaked on the default pretty-printed path would have gone
  // unnoticed. This exercises the CLI's default output path directly.
  const { stdout } = await exec(process.execPath, [
    "--import", "tsx", "src/cli.ts", "run",
    "--task", "examples/generic/task.json",
    "--source", "examples/generic/source.txt",
    "--root", await tempRoot("cli-default-output"),
  ]);
  assert.match(stdout, /\n {2}"outcome": \{\n {4}"status": "success"\n {2}\}/, "default output must be the pretty-printed (non-compact) form, and outcome must be visible in it");
  const result = JSON.parse(stdout);
  assert.equal(result.ok, true);
  assert.deepEqual(result.outcome, { status: "success" });
});

const cli = (...args: string[]) => exec(process.execPath, ["--import", "tsx", "src/cli.ts", ...args]);

async function refusedWith(args: string[], message: RegExp): Promise<void> {
  await assert.rejects(() => cli(...args), (error: any) => {
    assert.equal(error.code, 1);
    const result = JSON.parse(error.stdout);
    assert.equal(result.error.code, "INVALID_ARGUMENT");
    assert.match(result.error.message, message);
    return true;
  });
}

// fieldwork#181: a flag's value placed before the run was read as the run.
test("CLI export and inspect find the run directory after flag values", async () => {
  const root = await tempRoot("cli-arg-order");
  const run = JSON.parse((await cli("run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--root", root, "--json")).stdout);
  const inspection = join(root, "inspection.json");
  const inspected = JSON.parse((await cli("inspect", "--output", inspection, "--include-excerpts", run.runDirectory, "--json")).stdout);
  assert.equal(inspected.ok, true);
  assert.match(await readFile(inspection, "utf8"), /ExtractionInspectorExport/);
  // Nothing in the fixture run is decided, so export refuses it for that
  // reason. Reaching the review check means the run directory was found;
  // before the fix the output path was read as the run (ENOENT).
  const exported = join(root, "reviewed.json");
  await assert.rejects(() => cli("export", "--output", exported, run.runDirectory, "--json"), (error: any) => {
    assert.equal(error.code, 1);
    assert.equal(JSON.parse(error.stdout).error.code, "EXPORT_UNDECIDED");
    return true;
  });
});

test("CLI open, inspect and export refuse ambiguous arguments instead of guessing the run", async () => {
  await refusedWith(["export", "a", "b", "--output", "x.json"], /export takes one <run>, got 2/);
  await refusedWith(["export", "run", "--output"], /--output requires a value/);
  await refusedWith(["export", "run", "--output", "--json"], /--output requires a value/);
  await refusedWith(["inspect", "run", "--output", "x.json", "--outptu", "y"], /inspect does not accept --outptu/);
  await refusedWith(["open", "--theme", "dark", "--json"], /open requires <run>/);
  await refusedWith(["open", "run", "--port", "1", "--port", "2"], /--port may be given only once/);
});

// fieldwork#182: --port went through Number() unchecked.
test("CLI open refuses a --port that is not an integer from 0 to 65535", async () => {
  for (const port of ["abc", "70000", "", " ", "0x50", "1.5", "-1"]) {
    await refusedWith(["open", "--port", port, "does-not-exist"], /--port must be an integer from 0 to 65535/);
  }
  await refusedWith(["open", "does-not-exist", "--port"], /--port requires a value/);
});

test("CLI open reads the run after --port and serves it on that port", async () => {
  const root = await tempRoot("cli-open-port");
  const run = JSON.parse((await cli("run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--root", root, "--json")).stdout);
  const probe = createServer();
  await new Promise<void>((resolveListen) => probe.listen({ host: "127.0.0.1", port: 0 }, () => resolveListen()));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolveClose) => probe.close(() => resolveClose()));
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "open", "--port", String(port), run.runDirectory, "--json"]);
  try {
    const line = await new Promise<string>((resolveLine, reject) => {
      let stdout = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        if (stdout.includes("\n")) resolveLine(stdout.split("\n")[0]!);
      });
      child.once("exit", (code) => reject(new Error(`open exited ${code} before printing: ${stdout}`)));
    });
    const result = JSON.parse(line);
    assert.equal(result.ok, true);
    assert.equal(new URL(result.url).port, String(port));
  } finally {
    child.kill("SIGINT");
  }
});

// fieldwork#183: limit options were ignored, even malformed, without a model runtime.
test("CLI refuses runtime limit options when no model runtime is selected", async () => {
  const base = ["run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--json"];
  await refusedWith([...base, "--max-attempts", "abc"], /--max-attempts applies only to a model runtime/);
  await refusedWith([...base, "--max-attempts", "3"], /--max-attempts applies only to a model runtime/);
  await refusedWith([...base, "--runtime", "fixture", "--max-chunks", "0"], /--max-chunks applies only to a model runtime/);
  await refusedWith([...base, "--max-tokens-per-attempt", "100"], /--max-tokens-per-attempt applies only/);
  await refusedWith([...base, "--role", "extractor"], /--role applies only to a model runtime/);
  await refusedWith(
    [...base, "--datum-role", "extraction-default", "--max-cost-usd", "1", "--estimated-usd-per-1k-tokens", "1", "--role", "x"],
    /--role applies only to --runtime profiles, not --datum-role/,
  );
  await refusedWith(
    ["recheck", "--source-id", "s", "--prior-run", "p", "--task", "examples/generic/task.json", "--registry", join(await tempRoot("cli-recheck-registry"), "registry.json"), "--max-elapsed-ms", "x"],
    /--max-elapsed-ms applies only to a model runtime/,
  );
});

// fieldwork#184: a batch with a failed source exited 0.
test("CLI batch with a failed source prints the batch and exits 3, keeping successful siblings", async () => {
  const root = await tempRoot("cli-batch-failed");
  await assert.rejects(
    () => exec(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--task", "examples/generic/task.json", "--source", "examples/generic/source.txt", "--source", join(root, "does-not-exist.txt"), "--root", root, "--json"]),
    (error: any) => {
      assert.equal(error.code, 3);
      const batch = JSON.parse(error.stdout);
      assert.equal(batch.ok, true);
      assert.equal(batch.complete, false);
      assert.deepEqual(batch.items.map((item: { id: string; ok: boolean }) => [item.id, item.ok]), [["source-1", true], ["source-2", false]]);
      assert.match(batch.items[0].run.runDirectory, /run-/);
      return true;
    },
  );
});

test("demo opens a temporary real review from an empty folder and removes it on exit", async () => {
  const { readdir } = await import("node:fs/promises");
  const { fileURLToPath } = await import("node:url");
  const { once } = await import("node:events");
  const { createInterface } = await import("node:readline");
  const cwd = await tempRoot("first-review");
  const command = ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "demo"];
  await assert.rejects(exec(process.execPath, [...command, "--source", "anything"], { cwd }));
  const child = spawn(process.execPath, [...command, "--json"], { cwd, env: { ...process.env, TMPDIR: cwd } });
  const closed = once(child, "close");
  try {
    const lines = createInterface({ input: child.stdout });
    const first = await lines[Symbol.asyncIterator]().next();
    assert.ok(!first.done, "demo failed to start");
    const { url, temporary } = JSON.parse(first.value);
    assert.equal(temporary, true);
    const { origin, hash, hostname } = new URL(url);
    assert.equal(hostname, "127.0.0.1");
    assert.equal((await fetch(origin + "/api/v1/run")).ok, false);
    const response = await fetch(origin + "/api/v1/run", {
      headers: { "x-fieldwork-capability": new URLSearchParams(hash.slice(1)).get("cap")! },
    });
    assert.equal((await response.json()).review.snapshot.items.length, 7);
  } finally {
    // Simulate a second shutdown signal forwarded by npm.
    child.kill("SIGTERM");
    child.kill("SIGINT");
    const [code] = await closed;
    assert.equal(code, 0);
  }
  assert.deepEqual((await readdir(cwd)).filter(name => name.startsWith("fieldwork-demo-") || name === ".fieldwork"), []);
});
