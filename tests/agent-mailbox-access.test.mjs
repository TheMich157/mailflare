import assert from "node:assert/strict";
import test from "node:test";
import { loadApp } from "./helpers/real-db.mjs";

const { app, newDatabase } = await loadApp("agent-mailbox-access", `
	export { runEmailTool, EMAIL_TOOL_NAMES } from "./src/lib/agent/tools.ts";
	export { createAgentChatStream } from "./src/lib/agent/chat.ts";
	export { confirmAgentSend } from "./src/lib/agent/approvals/utils.ts";
	export { getMailboxAccessLevel } from "./src/lib/mailboxes/access.ts";
	export { getMailboxSettingsAccess } from "./src/lib/mailboxes/settings-access.ts";
`);

const staff = { id: "staff", email: "staff@example.com", role: "admin", isPrimaryAdmin: true, canManageUsers: true };
const delegate = { id: "delegate", email: "delegate@example.com", role: "user", isPrimaryAdmin: false, canManageUsers: false };

function seed() {
	return `
		INSERT INTO users (id, email, password_hash, name, role, is_primary_admin, can_manage_users, created_at) VALUES
			('staff', 'staff@example.com', 'hash', 'Staff', 'admin', 1, 1, 1),
			('colleague', 'colleague@example.com', 'hash', 'Colleague', 'user', 0, 0, 1),
			('delegate', 'delegate@example.com', 'hash', 'Delegate', 'user', 0, 0, 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at)
			VALUES ('domain-1', 'staff', 'example.com', 'zone-1', 'active', 1);
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, created_at) VALUES
			('mb-staff', 'staff', 'domain-1', 'staff', 'personal', 1),
			('mb-colleague', 'colleague', 'domain-1', 'colleague', 'personal', 1),
			('mb-shared', 'staff', 'domain-1', 'shared', 'shared', 1);
		INSERT INTO mailbox_access (id, mailbox_id, user_id, permission, created_at) VALUES
			('acc-read', 'mb-shared', 'delegate', 'read_only', 1);
		INSERT INTO messages (id, user_id, mailbox_id, direction, from_addr, to_addr, subject, text_body, status, thread_id, created_at) VALUES
			('secret', 'colleague', 'mb-colleague', 'inbound', 'outsider@example.net', 'colleague@example.com', 'Confidential', 'SECRET-COLLEAGUE-BODY', 'received', 'thread-secret', 2),
			('shared-mail', 'staff', 'mb-shared', 'inbound', 'customer@example.net', 'shared@example.com', 'Shared question', 'Hello shared mailbox', 'received', 'thread-shared', 3),
			('own-mail', 'staff', 'mb-staff', 'inbound', 'customer@example.net', 'staff@example.com', 'Own question', 'Hello staff', 'received', 'thread-own', 4);
	`;
}

test("a staff member's assistant cannot read mailboxes they cannot access", async (t) => {
	const fixture = await newDatabase(t, seed());
	const denied = { env: fixture.env, user: staff, mailboxId: "mb-colleague", origin: "chat" };
	const own = { ...denied, mailboxId: "mb-staff" };
	assert.equal(await app.getMailboxAccessLevel(fixture.db, staff, "mb-colleague"), null);
	assert.equal((await app.getMailboxSettingsAccess(fixture.env, staff, "mb-colleague"))?.canRead, true);

	for (const name of ["list_emails", "search_emails"]) {
		await assert.rejects(app.runEmailTool(denied, name, name === "search_emails" ? { query: "Confidential", limit: 20 } : { folder: "inbox", limit: 20 }), /Mailbox not found or permission denied/);
	}
	await assert.rejects(app.runEmailTool(denied, "get_email", { emailId: "secret" }), /Mailbox not found or permission denied/);
	await assert.rejects(app.runEmailTool(denied, "get_thread", { emailId: "secret" }), /Mailbox not found or permission denied/);
	await assert.rejects(app.runEmailTool(own, "get_email", { emailId: "secret", mailboxId: "mb-colleague" }), /Mailbox not found or permission denied/);
	await assert.rejects(app.runEmailTool(own, "list_emails", { folder: "inbox", limit: 20, mailboxId: "mb-colleague" }), /Mailbox not found or permission denied/);

	const listed = await app.runEmailTool(own, "list_emails", { folder: "inbox", limit: 20 });
	assert.deepEqual(listed.emails.map((email) => email.id), ["own-mail"]);
	const searched = await app.runEmailTool(own, "search_emails", { query: "SECRET-COLLEAGUE-BODY", limit: 20 });
	assert.deepEqual(searched.emails, []);
	await assert.rejects(app.runEmailTool(own, "get_email", { emailId: "secret" }), (error) => {
		assert.match(error.message, /Message not found/);
		assert.equal(error.message.includes("SECRET-COLLEAGUE-BODY"), false);
		assert.equal(error.message.includes("Confidential"), false);
		return true;
	});
	await assert.rejects(
		app.createAgentChatStream(denied, "Read colleague's confidential mail"),
		/Mailbox not found/,
	);
});

test("read access follows getMailboxAccessLevel and sending still needs an explicit confirmation", async (t) => {
	const fixture = await newDatabase(t, seed());
	const reader = { env: fixture.env, user: delegate, mailboxId: "mb-shared", origin: "chat" };
	assert.equal((await app.getMailboxAccessLevel(fixture.db, delegate, "mb-shared"))?.canRead, true);
	assert.equal((await app.getMailboxAccessLevel(fixture.db, delegate, "mb-colleague")), null);
	const visible = await app.runEmailTool(reader, "list_emails", { folder: "inbox", limit: 20 });
	assert.deepEqual(visible.emails.map((email) => email.id), ["shared-mail"]);
	const opened = await app.runEmailTool(reader, "get_email", { emailId: "shared-mail" });
	assert.match(opened.text, /Hello shared mailbox/);
	await assert.rejects(app.runEmailTool(reader, "draft_email", { to: "customer@example.net", subject: "Reply", body: "Sending now." }), /Mailbox not found or permission denied/);
	await assert.rejects(app.runEmailTool({ ...reader, mailboxId: "mb-colleague" }, "get_email", { emailId: "secret" }), /Mailbox not found or permission denied/);

	fixture.sqlite.prepare("UPDATE mailbox_access SET permission = 'send_on_behalf' WHERE id = 'acc-read'").run();
	const draft = await app.runEmailTool(reader, "draft_email", { to: "customer@example.net", subject: "Reply", body: "Please confirm before this goes out." });
	assert.equal(draft.status, "draft_created");
	assert.equal(app.EMAIL_TOOL_NAMES.includes("send_email"), false);
	const review = await app.runEmailTool(reader, "review_draft_send", { draftId: draft.draftId, expectedRevision: draft.revision });
	assert.equal(review.status, "pending_approval");
	assert.equal(fixture.sqlite.prepare("SELECT status FROM messages WHERE id = ?").get(draft.draftId).status, "draft");
	assert.equal(fixture.sqlite.prepare("SELECT count(*) AS count FROM outbound_jobs").get().count, 0);
	await assert.rejects(app.runEmailTool({ ...reader, origin: "mcp" }, "review_draft_send", { draftId: draft.draftId, expectedRevision: draft.revision }), /review/);
	assert.equal(fixture.sqlite.prepare("SELECT status FROM messages WHERE id = ?").get(draft.draftId).status, "draft");

	const approvalId = review.reviewUrl.split("/").pop();
	fixture.sqlite.prepare("DELETE FROM mailbox_access WHERE user_id = 'delegate'").run();
	await assert.rejects(app.confirmAgentSend(fixture.env, delegate, approvalId), /Mailbox not found or permission denied/);
	assert.equal(fixture.sqlite.prepare("SELECT status FROM messages WHERE id = ?").get(draft.draftId).status, "draft");
	assert.equal(fixture.sqlite.prepare("SELECT status FROM agent_send_approvals WHERE id = ?").get(approvalId).status, "pending");
	assert.equal(fixture.sqlite.prepare("SELECT count(*) AS count FROM outbound_jobs").get().count, 0);
});
