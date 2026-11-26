ALTER TABLE "plans" ALTER COLUMN "migration_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "server_id" uuid;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plans_server_version" ON "plans" USING btree ("server_id","version");--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_owner" CHECK (num_nonnulls("plans"."migration_id", "plans"."server_id") = 1);