import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { transpileModule, ScriptTarget, ModuleKind } from "typescript";

test("the actual sky shader draws moving clouds and freezes them when animation is disabled", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  // Isolate the production sky from the moving car, beacon, UI and map.
  const modules: Record<string, string> = {
    "sky.js": transpileModule(readFileSync("src/game/sky.ts", "utf8"), {
      compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ES2022 }
    }).outputText,
    "three.module.js": readFileSync("node_modules/three/build/three.module.js", "utf8"),
    "three.core.js": readFileSync("node_modules/three/build/three.core.js", "utf8")
  };
  await page.route("**/__sky-test/**", route => {
    const source = modules[new URL(route.request().url()).pathname.split("/").at(-1)!];
    return source ? route.fulfill({ contentType: "text/javascript", body: source }) : route.abort();
  });
  await page.route("**/__sky-test", route => route.fulfill({ contentType: "text/html", body: `
    <!doctype html><script type="importmap">{"imports":{"three":"/__sky-test/three.module.js"}}</script>
  ` }));
  await page.goto("/__sky-test");
  const result = await page.evaluate(async () => {
    const THREE = await import("three"), skyPath = "/__sky-test/sky.js";
    const { createSkyDome } = await import(skyPath);
    const renderer = new THREE.WebGLRenderer({ preserveDrawingBuffer: true });
    renderer.setSize(640, 360); renderer.setClearColor("#c2dfe5");
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.25;
    document.body.appendChild(renderer.domElement);
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(70, 640 / 360, .2, 1600);
    camera.lookAt(0, .35, -1);
    const sky = createSkyDome(); scene.add(sky.mesh);
    const pixels = () => {
      renderer.render(scene, camera);
      const gl = renderer.getContext(), output = new Uint8Array(640 * 360 * 4);
      gl.readPixels(0, 0, 640, 360, gl.RGBA, gl.UNSIGNED_BYTE, output);
      return output;
    };
    sky.update(camera, 0, true);
    const before = pixels();
    for (let frame = 0; frame < 60; frame++) sky.update(camera, 100, true);
    const after = pixels();
    for (let frame = 0; frame < 60; frame++) sky.update(camera, 100, false);
    const paused = pixels();
    let movingPixels = 0, pausedPixels = 0, cloudyPixels = 0;
    for (let i = 0; i < before.length; i += 4) {
      if (Math.abs(before[i] - after[i]) > 3) movingPixels++;
      if (after[i] !== paused[i] || after[i + 1] !== paused[i + 1] || after[i + 2] !== paused[i + 2]) pausedPixels++;
      if (after[i] > 200 && after[i + 1] > 200 && after[i + 2] > 200) cloudyPixels++;
    }
    sky.mesh.geometry.dispose(); sky.mesh.material.dispose(); renderer.dispose();
    return { movingPixels, pausedPixels, cloudyPixels };
  });
  expect(result.movingPixels).toBeGreaterThan(3000);
  expect(result.cloudyPixels).toBeGreaterThan(3000);
  expect(result.pausedPixels).toBe(0);
  expect(errors).toEqual([]);
});
