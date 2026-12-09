/* Copies the static site into public/ for the Sites bundle.
   The Worker serves public/ as assets and answers /api/* itself. */
import { cp, mkdir, rm, readdir } from "node:fs/promises";
import { join } from "node:path";

const root = process.cwd();
const out = join(root, "public");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await cp(join(root, "index.html"), join(out, "index.html"));
for (const dir of ["css", "js"]) {
  await cp(join(root, dir), join(out, dir), { recursive: true });
}
for (const f of ["robots.txt", "sitemap.xml", "google26e6e7b07e64769e.html"]) {
  try { await cp(join(root, f), join(out, f)); } catch (e) { /* skip if missing */ }
}

const files = [];
async function walk(dir, prefix = "") {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) await walk(join(dir, entry.name), rel);
    else files.push(rel);
  }
}
await walk(out);
console.log("public/ built: " + files.length + " files");
