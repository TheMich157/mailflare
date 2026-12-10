import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const PUBLISH = new Set(["publish-image.yml", "docker-image.yml"]);

function workflows(dir, found = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === "target" || entry.name === ".git") continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) workflows(path, found);
		else if (entry.isFile() && path.includes(`${sep}.github${sep}workflows${sep}`) && entry.name.endsWith(".yml")) found.push(path);
	}
	return found;
}

test("every workflow token is read-only except the image publish jobs", () => {
	const files = workflows(root);
	assert.ok(files.length >= 8, files.join("\n"));
	for (const file of files) {
		const text = readFileSync(file, "utf8");
		const name = file.split(sep).at(-1);
		assert.match(text, /^permissions:/m, file);
		assert.doesNotMatch(text, /contents:\s*write/, file);
		assert.doesNotMatch(text, /id-token:\s*write/, file);
		if (PUBLISH.has(name)) assert.match(text, /packages:\s*write/, file);
		else assert.doesNotMatch(text, /packages:\s*write/, file);
	}
});
