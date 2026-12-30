import { cp, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";
if (basePath && !/^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(basePath))
  throw new Error("NEXT_PUBLIC_BASE_PATH must be empty or a path such as /FrankfurtRacer (no trailing slash).");
await mkdir(join(root, ".local"), { recursive: true });
const stage = await mkdtemp(join(root, ".local", "pages-build-"));
try {
  // Stage a client-only app: Next cannot export dynamic API routes. Never move or edit the server tree.
  for (const file of ["src", "public", "package.json", "tsconfig.json", "next-env.d.ts", "next.config.ts"]) {
    await cp(join(root, file), join(stage, file), {
      recursive: true,
      filter: source => !["src/app/api", "src/lib/server"].includes(relative(root, source))
    });
  }
  await symlink(join(root, "node_modules"), join(stage, "node_modules"), "dir");
  await new Promise((done, reject) => {
    const child = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "build", "--webpack"], {
      cwd: stage, stdio: "inherit",
      env: { ...process.env, NEXT_PUBLIC_STATIC_EXPORT: "true", NEXT_PUBLIC_BASE_PATH: basePath }
    });
    child.on("error", reject);
    child.on("exit", code => code === 0 ? done() : reject(new Error(`Static build failed (${code}).`)));
  });
  await writeFile(join(stage, "out", ".nojekyll"), "");
  await rm(join(root, "out"), { recursive: true, force: true });
  await rename(join(stage, "out"), join(root, "out"));
  console.log(`Static edition ready in out/ at ${basePath || "/"}. No APIs or database required.`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
