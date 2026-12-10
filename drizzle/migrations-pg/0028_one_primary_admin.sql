-- Keep one primary admin before the unique index. See the SQLite migration.
UPDATE "users" SET "is_primary_admin" = false
WHERE "is_primary_admin"
	AND "id" <> (
		SELECT "id" FROM "users"
		WHERE "is_primary_admin"
		ORDER BY "disabled" ASC, "created_at" ASC, "id" ASC
		LIMIT 1
	);
--> statement-breakpoint
CREATE UNIQUE INDEX "users_one_primary_admin_idx" ON "users" ("is_primary_admin") WHERE "is_primary_admin";
