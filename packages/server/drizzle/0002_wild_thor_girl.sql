CREATE TABLE "chat_access" (
	"chat_id" uuid NOT NULL,
	"principal_type" text NOT NULL,
	"principal_id" uuid NOT NULL,
	"role" text NOT NULL,
	"granted_by" uuid,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_access_chat_id_principal_type_principal_id_pk" PRIMARY KEY("chat_id","principal_type","principal_id")
);
--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_access" ADD CONSTRAINT "chat_access_chat_id_chats_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("chat_id") ON DELETE cascade ON UPDATE no action;