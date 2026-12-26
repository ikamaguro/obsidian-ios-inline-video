import esbuild from "esbuild";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpFile = path.join(os.tmpdir(), `ivp-tests-${Date.now()}.mjs`);

try {
	await esbuild.build({
		entryPoints: ["tests/utils.test.ts"],
		bundle: true,
		platform: "node",
		format: "esm",
		outfile: tmpFile,
	});
	execFileSync(process.execPath, ["--test", tmpFile], { stdio: "inherit" });
} finally {
	if (fs.existsSync(tmpFile)) {
		fs.unlinkSync(tmpFile);
	}
}
