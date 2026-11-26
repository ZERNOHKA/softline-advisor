import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createServer, type AddressInfo } from "node:net";

function launch(port: number) {
  return spawn(
    process.execPath,
    ["--env-file-if-exists=.env", "dist/apps/api/main.js"],
    {
      env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}
test(
  "built entry point serves six routes to a separate HTTP client",
  { timeout: 20000 },
  async () => {
    const child = launch(0);
    const closed = once(child, "close");
    try {
      const lines = createInterface({ input: child.stdout });
      const timer = setTimeout(() => child.kill(), 12000);
      try {
        let ready = false;
        for await (const line of lines) {
          const base = line.match(
            /^Softline Advisor (http:\/\/127\.0\.0\.1:\d+)$/,
          )?.[1];
          if (!base) continue;
          for (const path of [
            "health",
            "catalog/stats",
            "products/search?q=300447985",
            "products/52446",
            "categories?limit=1",
            "vendors?limit=1",
          ]) {
            const res: Response = await fetch(base + "/api/" + path, {
              signal: AbortSignal.timeout(3000),
            });
            assert.equal(res.status, 200, path);
            assert.ok(await res.json());
          }
          ready = true;
          break;
        }
        assert.equal(ready, true);
      } finally {
        clearTimeout(timer);
        lines.close();
      }
    } finally {
      child.kill();
      await closed;
    }
  },
);
test(
  "occupied port reports failure at startup",
  { timeout: 15000 },
  async () => {
    const occupied = createServer();
    occupied.listen(0, "127.0.0.1");
    await once(occupied, "listening");
    const child = launch((occupied.address() as AddressInfo).port);
    const timer = setTimeout(() => child.kill(), 8000);
    let error = "",
      output = "";
    child.stderr.on("data", (part) => {
      error += part;
    });
    child.stdout.on("data", (part) => {
      output += part;
    });
    try {
      const [code] = await once(child, "close");
      assert.equal(code, 1);
      assert.match(error, /EADDRINUSE/);
      assert.doesNotMatch(output, /Softline Advisor http/);
    } finally {
      clearTimeout(timer);
      child.kill();
      await new Promise<void>((done) => occupied.close(() => done()));
    }
  },
);
