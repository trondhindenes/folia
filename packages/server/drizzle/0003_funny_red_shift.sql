CREATE TABLE "pending_grants" (
	"chat_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"granted_by" uuid,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_grants_chat_id_email_pk" PRIMARY KEY("chat_id","email")
);
--> statement-breakpoint
ALTER TABLE "pending_grants" ADD CONSTRAINT "pending_grants_chat_id_chats_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("chat_id") ON DELETE cascade ON UPDATE no action;