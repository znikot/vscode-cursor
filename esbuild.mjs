import * as esbuild from "esbuild";

const watch = process.argv.includes("--watch");

/** @type {import('esbuild').BuildOptions} */
const shared = {
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  outdir: "dist",
  sourcemap: true,
  minify: !watch,
  logLevel: "info",
};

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

const webview = {
  ...shared,
  entryPoints: [{ in: "src/webview/main.ts", out: "webview" }],
};

const styles = {
  entryPoints: [{ in: "src/webview/style.css", out: "webview" }],
  bundle: true,
  outdir: "dist",
  logLevel: "info",
  minify: !watch,
};

if (watch) {
  const contexts = await Promise.all([esbuild.context(extension), esbuild.context(webview), esbuild.context(styles)]);
  await Promise.all(contexts.map((ctx) => ctx.watch()));
} else {
  await Promise.all([esbuild.build(extension), esbuild.build(webview), esbuild.build(styles)]);
}
