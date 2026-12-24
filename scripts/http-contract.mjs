import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import openapiTS, { astToString } from "openapi-typescript";

const fixtures = ["email_login", "profile", "my_plan_and_quota", "public_catalog", "account", "token_limit"];
const repository = "Clip-Insights/backend";
const [checkout, revision, ...extra] = process.argv.slice(2);
if (process.argv.length > 2 && (!checkout || !/^[a-f0-9]{40}$/.test(revision ?? "") || extra.length)) {
  throw new Error("Usage: node scripts/http-contract.mjs [backend-checkout full-commit-sha]");
}
const dir = new URL("../contracts/http/", import.meta.url);
const read = name => readFileSync(new URL(name, dir), "utf8");
const upstream = path => execFileSync("git", ["-C", checkout, "show", revision + ":contracts/" + path], { encoding: "utf8" });
const digest = text => createHash("sha256").update(text).digest("hex");
const json = value => JSON.stringify(value, null, 2) + "\n";
const files = {};
for (const id of fixtures) {
  const name = id + ".json";
  files[name] = checkout ? upstream("http/v1/" + name) : read(name);
}

if (checkout) {
  const source = JSON.parse(upstream("openapi/v1/openapi.json"));
  const schemas = {};
  // Follow only local schema references reachable from the consumed operations.
  function collect(value) {
    if (!value || typeof value !== "object") return;
    if (value.$ref) {
      const name = /^#\/components\/schemas\/(\w+)$/.exec(value.$ref)?.[1];
      if (!name || !Object.hasOwn(source.components.schemas, name)) throw new Error("Unsupported reference " + value.$ref);
      if (!Object.hasOwn(schemas, name)) {
        schemas[name] = source.components.schemas[name];
        collect(schemas[name]);
      }
    }
    Object.values(value).forEach(collect);
  }
  const paths = {};
  for (const body of Object.values(files)) {
    for (const { routes, method } of JSON.parse(body).operations) {
      // Links with ids are recorded as sent; `route_template` names the documented path.
      const path = (routes.route_template ?? routes.canonical).replace(/<(?:\w+:)?(\w+)>/g, "{$1}");
      const verb = method.toLowerCase();
      const operation = source.paths[path]?.[verb];
      if (!operation) throw new Error("Missing operation " + path);
      (paths[path] ??= {})[verb] = operation;
      collect(operation);
    }
  }
  files["openapi.json"] = json({ openapi: source.openapi, info: source.info, paths, components: { schemas, securitySchemes: source.components.securitySchemes } });
} else {
  files["openapi.json"] = read("openapi.json");
}
const pin = checkout ? { revision } : JSON.parse(read("lock.json"));
if (!/^[a-f0-9]{40}$/.test(pin.revision)) throw new Error("Missing backend revision");
const sha256 = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, digest(text)]));
files["lock.json"] = json({ repository, revision: pin.revision, sha256 });
if (!checkout && files["lock.json"] !== read("lock.json")) throw new Error("HTTP contract digest mismatch");
// Fail before handing a reference to the resolver, even if the lock changed too.
const document = JSON.parse(files["openapi.json"], (key, value) => {
  if (key === "$ref" && !/^#\/components\/schemas\/\w+$/.test(value)) {
    throw new Error("Only local schema references are supported");
  }
  return value;
});
files["schema.d.ts"] = astToString(await openapiTS(document));
for (const [name, text] of Object.entries(files)) {
  if (checkout) writeFileSync(new URL(name, dir), text);
  else if (text !== read(name)) throw new Error("Stale HTTP contract: " + name);
}
