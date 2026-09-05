ALTER TABLE "login_attempts" ADD COLUMN "magic_token_hash" text;--> statement-breakpoint
ALTER TABLE "login_attempts" ADD COLUMN "magic_email" text;