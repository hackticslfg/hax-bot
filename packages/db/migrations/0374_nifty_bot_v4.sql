CREATE TABLE "agent_nifty_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"nifty_team_id" text NOT NULL,
	"nifty_member_id" text NOT NULL,
	"nifty_email" text,
	"token_ciphertext" text NOT NULL,
	"wrapped_data_key" text,
	"kek_id" text,
	"is_default_fallback" boolean DEFAULT false NOT NULL,
	"allowed_project_ids" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "nifty_handled_mentions" (
	"org_id" uuid NOT NULL,
	"nifty_team_id" text NOT NULL,
	"nifty_message_id" text NOT NULL,
	"nifty_member_id" text NOT NULL,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nifty_handled_mentions_pk" PRIMARY KEY("org_id","nifty_team_id","nifty_message_id","nifty_member_id")
);
--> statement-breakpoint
CREATE TABLE "nifty_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"thread_id" uuid,
	"team_id" text NOT NULL,
	"kind" text NOT NULL,
	"target_id" text NOT NULL,
	"project_id" text,
	"last_event_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_nifty_bindings" ADD CONSTRAINT "agent_nifty_bindings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_nifty_bindings" ADD CONSTRAINT "agent_nifty_bindings_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nifty_handled_mentions" ADD CONSTRAINT "nifty_handled_mentions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nifty_items" ADD CONSTRAINT "nifty_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nifty_items" ADD CONSTRAINT "nifty_items_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_nifty_bindings_seat_idx" ON "agent_nifty_bindings" USING btree ("org_id","nifty_team_id","nifty_member_id");--> statement-breakpoint
CREATE INDEX "agent_nifty_bindings_agent_idx" ON "agent_nifty_bindings" USING btree ("org_id","agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "nifty_items_target_idx" ON "nifty_items" USING btree ("org_id","agent_id","team_id","kind","target_id");--> statement-breakpoint
-- deploy-safe: the v4 receiver uses per-seat bindings. Stop the legacy v2 receiver before this migration.
ALTER TABLE "organization_settings" DROP COLUMN "nifty";
