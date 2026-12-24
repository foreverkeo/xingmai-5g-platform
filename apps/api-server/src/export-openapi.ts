import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { buildApiApp } from "./app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const { app, close } = await buildApiApp();
  const doc = app.swagger();
  const yamlStr = YAML.stringify(doc);
  const outPath = path.resolve(__dirname, "../../../docs/openapi.yaml");
  fs.writeFileSync(outPath, yamlStr, "utf8");
  console.log(`[openapi] Exported OpenAPI 3.0 YAML to ${outPath} (${yamlStr.length} bytes)`);
  await close();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
