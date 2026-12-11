import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp(
	"jmap-filenode",
	`
		export { openFileBucket } from "./server/runtime/file-bucket.ts";
		export { buildSession } from "./src/lib/jmap/session.ts";
		export { processRequest, validateRequest } from "./src/lib/jmap/processor.ts";
		export { readBlob, storeUpload } from "./src/lib/jmap/blobs.ts";
		export { matchFileNodeGlob, validateFileNodeName } from "./src/lib/jmap/filenodes.ts";
		export { sharedDriveAccountId } from "./src/lib/jmap/ids.ts";
		export { CAPABILITY_CORE, CAPABILITY_FILENODE, CAPABILITY_PRINCIPALS, CAPABILITY_QUOTA } from "./src/lib/jmap/constants.ts";
	`,
);

function makeCtx(env, db, userId, email, role = "user") {
	return {
		env,
		db,
		auth: { userId, email, scopes: ["jmap"], user: { id: userId, email, role } },
		accountId: userId,
		origin: "https://mail.clipsyncloud.com",
		createdIds: {},
	};
}

async function callJmap(ctx, using, methodCalls) {
	const req = app.validateRequest({ using, methodCalls });
	return app.processRequest(ctx, req);
}

const SEED = `
	INSERT INTO users (id, email, password_hash, name, role, drive_enabled, created_at) VALUES
		('u1', 'michael@clipsyncloud.com', 'hash', 'Michael', 'admin', 1, 1),
		('u2', 'alex.support@clipsyncloud.com', 'hash', 'Alex Support', 'user', 1, 1),
		('u3', 'nodrive.hr@hr.clipsyncloud.com', 'hash', 'No Drive', 'user', 0, 1);
	INSERT INTO app_settings (id, drive_storage_limit_bytes, updated_at) VALUES ('default', 1024, 1)
		ON CONFLICT(id) DO UPDATE SET drive_storage_limit_bytes = 1024;
`;

test("buildSession advertises FileNode, Quota, Principals, and Shared space when Drive is enabled", () => {
	const ctx = makeCtx({}, {}, "u1", "michael@clipsyncloud.com");
	const enabled = app.buildSession(ctx, "s1", { driveEnabled: true });
	assert.ok(enabled.capabilities[app.CAPABILITY_FILENODE]);
	assert.ok(enabled.capabilities[app.CAPABILITY_QUOTA]);
	assert.ok(enabled.capabilities[app.CAPABILITY_PRINCIPALS]);
	assert.equal(enabled.primaryAccounts[app.CAPABILITY_FILENODE], "u1");
	assert.equal(enabled.accounts.u1.accountCapabilities[app.CAPABILITY_FILENODE].mayCreateTopLevelFileNode, true);
	const sharedId = app.sharedDriveAccountId("u1");
	assert.equal(enabled.accounts[sharedId].name, "Shared with me");
	assert.equal(enabled.accounts[sharedId].accountCapabilities[app.CAPABILITY_FILENODE].mayCreateTopLevelFileNode, false);

	const disabled = app.buildSession(ctx, "s1", { driveEnabled: false });
	assert.equal(disabled.capabilities[app.CAPABILITY_FILENODE], undefined);
	assert.equal(disabled.capabilities[app.CAPABILITY_QUOTA], undefined);
	assert.equal(disabled.accounts[sharedId], undefined);
});

test("glob matching and FileNode name validation handle Flectar patterns safely", () => {
	assert.equal(app.matchFileNodeGlob("*report*", "Q3 Report.pdf"), true);
	assert.equal(app.matchFileNodeGlob("*[*]draft*", "my*draft.txt"), true);
	assert.equal(app.matchFileNodeGlob("*[*]draft*", "myXdraft.txt"), false);
	assert.equal(app.matchFileNodeGlob("*[?]v1*", "notes?v1.md"), true);
	assert.equal(app.matchFileNodeGlob("*[[]tag]*", "[tag] spec.pdf"), true);

	assert.equal(app.validateFileNodeName("Budget 2026.pdf"), "Budget 2026.pdf");
	assert.equal(app.validateFileNodeName("../escape"), null);
	assert.equal(app.validateFileNodeName("a/b"), null);
	assert.equal(app.validateFileNodeName("a\\b"), null);
	assert.equal(app.validateFileNodeName("."), null);
	assert.equal(app.validateFileNodeName(".."), null);
	assert.equal(app.validateFileNodeName("bad\x00name"), null);
});

test("end-to-end FileNode lifecycle: folders, upload, download, query, rename, move, quota, sharing, and copy", async (t) => {
	const { env, db } = await newDatabase(t, SEED);
	const bucketDir = mkdtempSync(join(tmpdir(), "mailflare-jmap-drive-"));
	t.after(() => rmSync(bucketDir, { recursive: true, force: true }));
	env.BUCKET = app.openFileBucket(bucketDir);

	const u1 = makeCtx(env, db, "u1", "michael@clipsyncloud.com");
	const u2 = makeCtx(env, db, "u2", "alex.support@clipsyncloud.com");
	const u3 = makeCtx(env, db, "u3", "nodrive.hr@hr.clipsyncloud.com");
	const using = [app.CAPABILITY_CORE, app.CAPABILITY_FILENODE, app.CAPABILITY_QUOTA, app.CAPABILITY_PRINCIPALS];

	// Empty folder state check (Flectar calls FileNode/get with ids: [] for empty folders).
	let res = await callJmap(u1, using, [
		["FileNode/query", { accountId: "u1", filter: { isTopLevel: true }, position: 0, limit: 100 }, "q0"],
		["FileNode/get", { accountId: "u1", ids: [] }, "g0"],
	]);
	assert.deepEqual(res.methodResponses[0][1].ids, []);
	const initialState = res.methodResponses[1][1].state;
	assert.match(initialState, /^fn1:/);

	// FileNode/changes returns empty delta when state matches.
	res = await callJmap(u1, using, [["FileNode/changes", { accountId: "u1", sinceState: initialState }, "ch0"]]);
	assert.deepEqual(res.methodResponses[0][1].created, []);
	assert.equal(res.methodResponses[0][1].newState, initialState);

	// Create folder + upload file into it via JMAP upload + FileNode/set (including #ref).
	const contentBytes = new TextEncoder().encode("Hello ClipSync Webmail Drive!");
	const uploaded = await app.storeUpload(u1, contentBytes.buffer.slice(contentBytes.byteOffset, contentBytes.byteOffset + contentBytes.byteLength), "text/plain", "hello.txt");
	assert.ok(uploaded);

	res = await callJmap(u1, using, [[
		"FileNode/set",
		{
			accountId: "u1",
			ifInState: initialState,
			create: {
				dir1: { name: "Documents", parentId: null, blobId: null },
				file1: { name: "hello.txt", parentId: "#dir1", blobId: uploaded.blobId, type: "text/plain" },
			},
		},
		"set1",
	]]);
	const set1 = res.methodResponses[0][1];
	assert.deepEqual(set1.notCreated, {});
	const folderId = set1.created.dir1.id;
	const fileId = set1.created.file1.id;
	const fileBlobId = set1.created.file1.blobId;
	assert.equal(set1.created.dir1.nodeType, "directory");
	assert.equal(set1.created.file1.nodeType, "file");
	assert.equal(set1.created.file1.size, contentBytes.byteLength);
	assert.notEqual(set1.newState, initialState);

	// Download Drive blob back via readBlob and verify bytes match.
	const blob = await app.readBlob(u1, fileBlobId);
	assert.ok(blob);
	const downloadedText = await new Response(blob.body).text();
	assert.equal(downloadedText, "Hello ClipSync Webmail Drive!");

	// Unauthorized user cannot read unshared Drive blob.
	assert.equal(await app.readBlob(u2, fileBlobId), null);

	// Query by parentId and nameMatch glob.
	res = await callJmap(u1, using, [
		["FileNode/query", { accountId: "u1", filter: { parentId: folderId }, sort: [{ property: "name", isAscending: true }] }, "q1"],
		["FileNode/query", { accountId: "u1", filter: { nameMatch: "*HELLO*", ancestorId: folderId } }, "q2"],
	]);
	assert.deepEqual(res.methodResponses[0][1].ids, [fileId]);
	assert.deepEqual(res.methodResponses[1][1].ids, [fileId]);

	// Quota reports exact used bytes and configured hardLimit (1024).
	res = await callJmap(u1, using, [["Quota/get", { accountId: "u1", ids: null }, "qt1"]]);
	assert.equal(res.methodResponses[0][1].list[0].resourceType, "octets");
	assert.equal(res.methodResponses[0][1].list[0].used, contentBytes.byteLength);
	assert.equal(res.methodResponses[0][1].list[0].hardLimit, 1024);

	// Exceeding quota fails with overQuota.
	const bigBytes = new Uint8Array(1020);
	const bigUpload = await app.storeUpload(u1, bigBytes.buffer, "application/octet-stream", "big.bin");
	res = await callJmap(u1, using, [[
		"FileNode/set",
		{ accountId: "u1", ifInState: set1.newState, create: { big: { name: "big.bin", parentId: null, blobId: bigUpload.blobId } } },
		"setQuota",
	]]);
	assert.equal(res.methodResponses[0][1].notCreated.big.type, "overQuota");

	// Collision rename policy creates "Documents (2)".
	res = await callJmap(u1, using, [[
		"FileNode/set",
		{ accountId: "u1", ifInState: set1.newState, onExists: "rename", create: { dup: { name: "Documents", parentId: null, blobId: null } } },
		"setRename",
	]]);
	assert.equal(res.methodResponses[0][1].created.dup.name, "Documents (2)");
	const stateAfterDup = res.methodResponses[0][1].newState;

	// Principal lookup + Share folder with u2 (view only).
	res = await callJmap(u1, using, [
		["Principal/query", { accountId: "u1", filter: { text: "alex.support@clipsyncloud.com" }, limit: 100 }, "pq"],
		["Principal/get", { accountId: "u1", "#ids": { resultOf: "pq", name: "Principal/query", path: "/ids" } }, "pg"],
	]);
	assert.equal(res.methodResponses[1][1].list.length, 1);
	assert.equal(res.methodResponses[1][1].list[0].id, "u2");

	res = await callJmap(u1, using, [[
		"FileNode/set",
		{
			accountId: "u1",
			ifInState: stateAfterDup,
			update: { [folderId]: { "shareWith/u2": { mayRead: true } } },
		},
		"share1",
	]]);
	assert.deepEqual(res.methodResponses[0][1].notUpdated, {});

	// u2 sees shared folder at top level of "Shared with me" and sees child file inside it.
	const u2Shared = app.sharedDriveAccountId("u2");
	res = await callJmap(u2, using, [
		["FileNode/query", { accountId: u2Shared, filter: { isTopLevel: true } }, "sq1"],
		["FileNode/get", { accountId: u2Shared, ids: [folderId, fileId] }, "sg1"],
		["ShareNotification/query", { accountId: "u2", filter: { objectType: "FileNode" } }, "snq"],
		["ShareNotification/get", { accountId: "u2", "#ids": { resultOf: "snq", name: "ShareNotification/query", path: "/ids" } }, "sng"],
	]);
	assert.deepEqual(res.methodResponses[0][1].ids, [folderId]);
	assert.equal(res.methodResponses[1][1].list[0].parentId, null);
	assert.equal(res.methodResponses[1][1].list[0].myRights.mayRead, true);
	assert.equal(res.methodResponses[1][1].list[0].myRights.mayDelete, false);
	assert.equal(res.methodResponses[3][1].list[0].objectId, folderId);

	// u2 can download the shared file and copy it into their own personal Drive.
	const sharedBlob = await app.readBlob(u2, fileBlobId);
	assert.ok(sharedBlob);
	assert.equal(await new Response(sharedBlob.body).text(), "Hello ClipSync Webmail Drive!");

	const u2SharedState = res.methodResponses[1][1].state;
	const u2PersonalGet = await callJmap(u2, using, [["FileNode/get", { accountId: "u2", ids: [] }, "u2g"]]);
	const u2PersonalState = u2PersonalGet.methodResponses[0][1].state;

	res = await callJmap(u2, using, [[
		"FileNode/copy",
		{
			accountId: "u2",
			fromAccountId: u2Shared,
			ifFromInState: u2SharedState,
			ifInState: u2PersonalState,
			create: { [fileId]: { parentId: null, name: "Copied hello.txt" } },
			onSuccessDestroyOriginal: false,
		},
		"cp1",
	]]);
	assert.deepEqual(res.methodResponses[0][1].notCreated, {});
	assert.equal(res.methodResponses[0][1].created[fileId].name, "Copied hello.txt");

	// u3 has driveEnabled = 0 and is rejected with forbidden.
	res = await callJmap(u3, using, [["FileNode/query", { accountId: "u3", filter: { isTopLevel: true } }, "u3q"]]);
	assert.equal(res.methodResponses[0][0], "error");
	assert.equal(res.methodResponses[0][1].type, "forbidden");

	// Recursive destroy cleans up folder + child and frees quota back to 0.
	const preDelete = await callJmap(u1, using, [["FileNode/get", { accountId: "u1", ids: [] }, "pd"]]);
	const dupId = set1.created.dir1.id;
	res = await callJmap(u1, using, [[
		"FileNode/set",
		{ accountId: "u1", ifInState: preDelete.methodResponses[0][1].state, destroy: [dupId], onDestroyRemoveChildren: false },
		"delFail",
	]]);
	assert.equal(res.methodResponses[0][1].notDestroyed[dupId].type, "nodeHasChildren");

	res = await callJmap(u1, using, [[
		"FileNode/set",
		{ accountId: "u1", ifInState: preDelete.methodResponses[0][1].state, destroy: [dupId], onDestroyRemoveChildren: true },
		"delOk",
	]]);
	assert.deepEqual(res.methodResponses[0][1].destroyed, [dupId]);

	res = await callJmap(u1, using, [["Quota/get", { accountId: "u1", ids: null }, "qt2"]]);
	assert.equal(res.methodResponses[0][1].list[0].used, 0);
});
