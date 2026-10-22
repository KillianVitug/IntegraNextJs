CREATE TYPE "public"."employment_status_event_state" AS ENUM('Scheduled', 'Applied', 'Cancelled');--> statement-breakpoint
CREATE TYPE "public"."profile_change_request_status" AS ENUM('Pending', 'Approved', 'Denied', 'Cancelled');--> statement-breakpoint
CREATE TABLE "employee_employment_status_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"previous_status" "employment_status",
	"next_status" "employment_status" NOT NULL,
	"effective_date" date NOT NULL,
	"state" "employment_status_event_state" DEFAULT 'Scheduled' NOT NULL,
	"reason" text NOT NULL,
	"requires_final_pay" boolean DEFAULT false NOT NULL,
	"initiated_by_account_id" uuid,
	"applied_by_account_id" uuid,
	"cancelled_by_account_id" uuid,
	"cancellation_reason" text,
	"applied_at" timestamp,
	"cancelled_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employee_profile_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"requested_by_account_id" uuid NOT NULL,
	"status" "profile_change_request_status" DEFAULT 'Pending' NOT NULL,
	"original_values" jsonb NOT NULL,
	"proposed_values" jsonb NOT NULL,
	"request_reason" text,
	"source_employee_updated_at" timestamp NOT NULL,
	"source_references_updated_at" timestamp,
	"reviewed_by_account_id" uuid,
	"reviewer_note" text,
	"reviewed_at" timestamp,
	"applied_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admin_audit_events" ADD COLUMN "subject_employee_id" uuid;--> statement-breakpoint
ALTER TABLE "admin_audit_events" ADD COLUMN "before_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "admin_audit_events" ADD COLUMN "after_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "admin_audit_events" ADD COLUMN "metadata" jsonb;--> statement-breakpoint
ALTER TABLE "admin_audit_events" ADD COLUMN "correlation_id" varchar(120);--> statement-breakpoint
ALTER TABLE "employee_employment_status_events" ADD CONSTRAINT "employee_employment_status_events_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_employment_status_events" ADD CONSTRAINT "employee_employment_status_events_initiated_by_account_id_auth_accounts_id_fk" FOREIGN KEY ("initiated_by_account_id") REFERENCES "public"."auth_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_employment_status_events" ADD CONSTRAINT "employee_employment_status_events_applied_by_account_id_auth_accounts_id_fk" FOREIGN KEY ("applied_by_account_id") REFERENCES "public"."auth_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_employment_status_events" ADD CONSTRAINT "employee_employment_status_events_cancelled_by_account_id_auth_accounts_id_fk" FOREIGN KEY ("cancelled_by_account_id") REFERENCES "public"."auth_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_profile_change_requests" ADD CONSTRAINT "employee_profile_change_requests_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_profile_change_requests" ADD CONSTRAINT "employee_profile_change_requests_requested_by_account_id_auth_accounts_id_fk" FOREIGN KEY ("requested_by_account_id") REFERENCES "public"."auth_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_profile_change_requests" ADD CONSTRAINT "employee_profile_change_requests_reviewed_by_account_id_auth_accounts_id_fk" FOREIGN KEY ("reviewed_by_account_id") REFERENCES "public"."auth_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_employee_employment_status_scheduled" ON "employee_employment_status_events" USING btree ("employee_id") WHERE "employee_employment_status_events"."state" = 'Scheduled';--> statement-breakpoint
CREATE INDEX "idx_employee_employment_status_due" ON "employee_employment_status_events" USING btree ("state","effective_date");--> statement-breakpoint
CREATE INDEX "idx_employee_employment_status_history" ON "employee_employment_status_events" USING btree ("employee_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_employee_profile_change_pending" ON "employee_profile_change_requests" USING btree ("employee_id") WHERE "employee_profile_change_requests"."status" = 'Pending';--> statement-breakpoint
CREATE INDEX "idx_employee_profile_change_status_created" ON "employee_profile_change_requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "idx_employee_profile_change_requester" ON "employee_profile_change_requests" USING btree ("requested_by_account_id","created_at");--> statement-breakpoint
ALTER TABLE "admin_audit_events" ADD CONSTRAINT "admin_audit_events_subject_employee_id_employees_id_fk" FOREIGN KEY ("subject_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_admin_audit_entity_created" ON "admin_audit_events" USING btree ("entity_type","entity_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_admin_audit_actor_created" ON "admin_audit_events" USING btree ("actor_user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_admin_audit_employee_created" ON "admin_audit_events" USING btree ("subject_employee_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_admin_audit_action_created" ON "admin_audit_events" USING btree ("action","created_at");--> statement-breakpoint
CREATE INDEX "idx_auth_accounts_status_created" ON "auth_accounts" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "idx_employees_readiness_page" ON "employees" USING btree ("employee_type","deleted_at","last_name","first_name");--> statement-breakpoint
CREATE INDEX "idx_general_info_readiness_filters" ON "employees_general_info" USING btree ("employment_status","department_id","employee_id") WHERE "employees_general_info"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "idx_general_info_eligibility_dates" ON "employees_general_info" USING btree ("date_hired","separation_date");--> statement-breakpoint
INSERT INTO "employee_employment_status_events" (
	"employee_id",
	"previous_status",
	"next_status",
	"effective_date",
	"state",
	"reason",
	"requires_final_pay",
	"applied_at"
)
SELECT
	egi."employee_id",
	egi."employment_status",
	egi."employment_status",
	COALESCE(egi."separation_date", CURRENT_DATE),
	'Applied',
	'Baseline imported during Phase 1 migration.',
	true,
	COALESCE(egi."updated_at", egi."created_at", now())
FROM "employees_general_info" egi
INNER JOIN "employees" e ON e."id" = egi."employee_id"
WHERE e."deleted_at" IS NULL
	AND egi."deleted_at" IS NULL
	AND egi."employment_status" IN ('Resigned', 'Terminated', 'Finished Conctract');--> statement-breakpoint
INSERT INTO "admin_audit_events" (
	"actor_user_id",
	"entity_type",
	"entity_id",
	"action",
	"details",
	"subject_employee_id",
	"after_snapshot",
	"metadata",
	"created_at"
)
SELECT
	'system:phase1-backfill',
	'auth_account',
	aa."id"::text,
	'account.lifecycle_baseline',
	json_build_object('source', 'phase1_migration')::text,
	aa."employee_id",
	jsonb_build_object(
		'status', aa."status",
		'mustSetPassword', aa."must_set_password",
		'email', aa."email"
	),
	jsonb_build_object('source', 'phase1_migration'),
	aa."created_at"
FROM "auth_accounts" aa;
