ALTER TABLE listings ADD COLUMN submission_id TEXT;
--> statement-breakpoint
ALTER TABLE listings ADD COLUMN submission_status TEXT;
--> statement-breakpoint
ALTER TABLE listings ADD COLUMN submission_issues TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE listings ADD COLUMN submitted_at INTEGER;
