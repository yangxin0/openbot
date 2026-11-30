// Bundles the main process and the preload script for Electron (CommonJS, Node target).
for (const entry of ["src/main.ts", "src/preload.ts"]) {
  const out = await Bun.build({
    entrypoints: [entry],
    outdir: "dist",
    target: "node",
    format: "cjs",
    external: ["electron"],
    naming: "[name].cjs",
  });
  if (!out.success) {
    for (const log of out.logs) console.error(log);
    process.exit(1);
  }
}
console.log("built dist/main.cjs and dist/preload.cjs");

export {};
