import * as esbuild from "esbuild";
import { copyFileSync, cpSync, mkdirSync } from "node:fs";

const watch = process.argv.includes("--watch");

/** @type {import('esbuild').BuildOptions} */
const extension = {
  entryPoints: [{ in: "src/extension.ts", out: "extension" }],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outdir: "dist",
  external: ["vscode"],
  sourcemap: true,
  minify: !watch,
  logLevel: "info",
};

/** @type {import('esbuild').BuildOptions} */
const webview = {
  entryPoints: [{ in: "src/webview/main.ts", out: "webview" }],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  outdir: "dist",
  sourcemap: true,
  minify: !watch,
  logLevel: "info",
};

/** @type {import('esbuild').BuildOptions} */
const styles = {
  entryPoints: [{ in: "src/webview/style.css", out: "webview" }],
  bundle: true,
  outdir: "dist",
  logLevel: "info",
  minify: !watch,
};

/** @type {import('esbuild').BuildOptions} */
const planEditor = {
  entryPoints: [{ in: "src/webview/planEditorMain.ts", out: "planEditor" }],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  outdir: "dist",
  sourcemap: true,
  minify: !watch,
  logLevel: "info",
};

/** @type {import('esbuild').BuildOptions} */
const planEditorStyles = {
  entryPoints: [{ in: "src/webview/planEditor.css", out: "planEditor" }],
  bundle: true,
  outdir: "dist",
  logLevel: "info",
  minify: !watch,
};

function copyCodicons() {
  mkdirSync("dist", { recursive: true });
  copyFileSync("node_modules/@vscode/codicons/dist/codicon.ttf", "dist/codicon.ttf");
}

function copyKatexAssets() {
  mkdirSync("dist", { recursive: true });
  copyFileSync("node_modules/katex/dist/katex.min.css", "dist/katex.min.css");
  cpSync("node_modules/katex/dist/fonts", "dist/fonts", { recursive: true });
}

if (watch) {
  copyCodicons();
  copyKatexAssets();
  const contexts = await Promise.all([
    esbuild.context(extension),
    esbuild.context(webview),
    esbuild.context(styles),
    esbuild.context(planEditor),
    esbuild.context(planEditorStyles),
  ]);
  await Promise.all(contexts.map((ctx) => ctx.watch()));
} else {
  await Promise.all([
    esbuild.build(extension),
    esbuild.build(webview),
    esbuild.build(styles),
    esbuild.build(planEditor),
    esbuild.build(planEditorStyles),
  ]);
  copyCodicons();
  copyKatexAssets();
  console.log("dist/codicon.ttf");
}
