CREATE TABLE "nifty_deliveries" (
	"org_id" uuid NOT NULL,
	"install_id" uuid NOT NULL,
	"delivery_id" text NOT NULL,
	"payload_hash" text NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nifty_deliveries_install_id_delivery_id_pk" PRIMARY KEY("install_id","delivery_id")
);
--> statement-breakpoint
CREATE TABLE "nifty_installs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"token_ciphertext" text NOT NULL,
	"token_wrapped_data_key" text NOT NULL,
	"token_kek_id" text NOT NULL,
	"bot_member_id" text NOT NULL,
	"bot_name" text NOT NULL,
	"webhook_id" text NOT NULL,
	"webhook_secret_ciphertext" text NOT NULL,
	"webhook_wrapped_data_key" text NOT NULL,
	"webhook_kek_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"installed_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nifty_installs_orgId_unique" UNIQUE("org_id")
);
--> statement-breakpoint
CREATE TABLE "nifty_task_links" (
	"org_id" uuid NOT NULL,
	"install_id" uuid NOT NULL,
	"nifty_task_id" text NOT NULL,
	"thread_root_id" uuid NOT NULL,
	"last_seen_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nifty_task_links_install_id_nifty_task_id_pk" PRIMARY KEY("install_id","nifty_task_id")
);
--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "nifty" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "nifty_deliveries" ADD CONSTRAINT "nifty_deliveries_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nifty_deliveries" ADD CONSTRAINT "nifty_deliveries_install_id_nifty_installs_id_fk" FOREIGN KEY ("install_id") REFERENCES "public"."nifty_installs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nifty_installs" ADD CONSTRAINT "nifty_installs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nifty_installs" ADD CONSTRAINT "nifty_installs_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nifty_installs" ADD CONSTRAINT "nifty_installs_installed_by_user_id_users_id_fk" FOREIGN KEY ("installed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nifty_task_links" ADD CONSTRAINT "nifty_task_links_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nifty_task_links" ADD CONSTRAINT "nifty_task_links_install_id_nifty_installs_id_fk" FOREIGN KEY ("install_id") REFERENCES "public"."nifty_installs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "nifty_installs_channel_id_index" ON "nifty_installs" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "nifty_task_links_thread_root_id_index" ON "nifty_task_links" USING btree ("thread_root_id");