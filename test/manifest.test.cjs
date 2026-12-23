"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SOURCE_FILES = fs
  .readdirSync(ROOT)
  .filter((name) => name.endsWith(".js"))
  .map((name) => path.join(ROOT, name));

function readCatalog(id) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "locales", `${id}.json`), "utf8"));
}

const EN = readCatalog("en");
const ZH = readCatalog("zh");

// Every key the code can ask for at runtime, with dynamic key families expanded.
function usedKeys() {
  const keys = new Set();
  for (const file of SOURCE_FILES) {
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(/I18n\.T\((?:`([^`]+)`|"([^"]+)")/g)) {
      const key = match[1] ?? match[2];
      if (key === "bucket.${field}") {
        for (const field of ["input", "output", "reasoning", "cacheRead", "cacheWrite"]) {
          keys.add(`bucket.${field}`);
        }
      } else {
        keys.add(key);
      }
    }
  }
  return [...keys].sort();
}

function placeholders(template) {
  return [...template.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
}

const PLURAL_SUFFIXES = ["zero", "one", "two", "few", "many", "other"];

function baseOf(key) {
  const match = key.match(/^(.*)\.(zero|one|two|few|many|other)$/);
  return match ? match[1] : key;
}

function hasMessage(catalog, key) {
  if (Object.prototype.hasOwnProperty.call(catalog, key)) return true;
  return PLURAL_SUFFIXES.some((suffix) => Object.prototype.hasOwnProperty.call(catalog, `${key}.${suffix}`));
}

test("both catalogs are valid flat JSON objects of strings", () => {
  for (const [id, catalog] of [["en", EN], ["zh", ZH]]) {
    assert.equal(typeof catalog, "object", `${id} must be an object`);
    assert.ok(!Array.isArray(catalog));
    for (const [key, value] of Object.entries(catalog)) {
      assert.equal(typeof value, "string", `${id}:${key} must be a string`);
      assert.ok(value.length > 0, `${id}:${key} must not be empty`);
    }
  }
});

test("every message the code asks for exists in both catalogs", () => {
  const keys = usedKeys();
  assert.ok(keys.length > 50, "the scan should find the plugin's message keys");
  for (const key of keys) {
    assert.ok(hasMessage(EN, key), `locales/en.json is missing ${key}`);
    assert.ok(hasMessage(ZH, key), `locales/zh.json is missing ${key}`);
  }
});

test("both catalogs cover the same message families, allowing language-specific plural forms", () => {
  const enBases = [...new Set(Object.keys(EN).map(baseOf))].sort();
  const zhBases = [...new Set(Object.keys(ZH).map(baseOf))].sort();
  assert.deepEqual(zhBases, enBases);
  for (const base of enBases) {
    assert.ok(Object.keys(EN).some((key) => baseOf(key) === base), `en has no form of ${base}`);
    assert.ok(Object.keys(ZH).some((key) => baseOf(key) === base), `zh has no form of ${base}`);
  }
});

test("translations keep the same placeholders as English", () => {
  for (const [key, template] of Object.entries(EN)) {
    if (!Object.prototype.hasOwnProperty.call(ZH, key)) continue;
    assert.deepEqual(placeholders(ZH[key]), placeholders(template), `placeholders differ for ${key}`);
  }
  for (const base of [...new Set(Object.keys(EN).map(baseOf))]) {
    const collect = (catalog) =>
      [...new Set(Object.keys(catalog).filter((key) => baseOf(key) === base).flatMap((key) => placeholders(catalog[key])))].sort();
    assert.deepEqual(collect(ZH), collect(EN), `placeholders differ across forms of ${base}`);
  }
});

test("pluralized messages provide the English one/other forms used by I18n.T", () => {
  for (const key of ["turn.steps"]) {
    assert.ok(EN[`${key}.one`], `en needs ${key}.one`);
    assert.ok(EN[`${key}.other`], `en needs ${key}.other`);
    assert.ok(ZH[`${key}.other`], `zh needs ${key}.other`);
  }
});

test("no catalog exposes a cache hit ratio", () => {
  for (const [id, catalog] of [["en", EN], ["zh", ZH]]) {
    for (const [key, value] of Object.entries(catalog)) {
      assert.ok(!/命中率|hit rate|cache hit/i.test(value), `${id}:${key} mentions a cache hit ratio`);
    }
  }
});

test("plugin.toml declares the 1.22 GUI contract, the entry, the network capability and every store", () => {
  const toml = fs.readFileSync(path.join(ROOT, "plugin.toml"), "utf8");
  const lines = toml.split(/\r?\n/).map((line) => line.trim());
  const values = new Map();
  const stores = [];

  function parseValue(raw) {
    const value = raw.trim();
    if (value.startsWith('"') && value.endsWith('"')) return JSON.parse(value);
    if (value.startsWith("[") && value.endsWith("]")) {
      return value
        .slice(1, -1)
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => JSON.parse(part));
    }
    if (value === "true") return true;
    if (value === "false") return false;
    return value;
  }

  for (const line of lines) {
    if (!line || line.startsWith("#")) continue;
    if (line === "[[stores]]") {
      stores.push({});
      continue;
    }
    const assignment = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!assignment) continue;
    const [, key, raw] = assignment;
    if (stores.length > 0) stores[stores.length - 1][key] = parseValue(raw);
    else values.set(key, parseValue(raw));
  }

  assert.match(values.get("id"), /^[a-z][a-z0-9-]{0,63}$/);
  assert.equal(values.get("id"), "token-meter");
  assert.equal(values.get("contract"), "1.22");
  assert.match(values.get("version"), /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/);
  assert.equal(values.get("entry"), "init.js");
  assert.deepEqual(values.get("capabilities"), ["network"]);

  const allowed = new Set([
    "id", "name", "version", "contract", "description", "entry", "app", "os",
    "channels", "capabilities", "authors", "homepage", "license", "stores",
    "settings_search",
  ]);
  for (const key of values.keys()) assert.ok(allowed.has(key), `plugin.toml has unknown key ${key}`);

  const declared = stores.map((store) => [store.name, store.scope ?? "global"]);
  assert.deepEqual(declared, [
    ["currency", "global"],
    ["manualRate", "global"],
    ["autoRate", "global"],
    ["fxCache", "global"],
  ]);

  // The stores the code reads must all be declared.
  const init = fs.readFileSync(path.join(ROOT, "init.js"), "utf8");
  for (const match of init.matchAll(/Store\.Value\("([^"]+)"/g)) {
    assert.ok(declared.some(([name]) => name === match[1]), `store ${match[1]} is not declared`);
  }
});
