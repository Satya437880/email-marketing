ALTER TABLE "mailboxes" ADD COLUMN "imap_sent_last_uid" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailboxes" ADD COLUMN "imap_sent_uid_validity" text;