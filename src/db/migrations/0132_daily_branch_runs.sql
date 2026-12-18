-- One posted regular Daily/Legacy payment per employee and period. The claims
-- survive reversals, which remain adjustments rather than a second regular run.
CREATE TABLE daily_payroll_posting_claims (
  period_id uuid NOT NULL REFERENCES payroll_periods(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  run_id uuid NOT NULL REFERENCES payroll_runs(id),
  PRIMARY KEY (period_id, employee_id)
);
--> statement-breakpoint
INSERT INTO daily_payroll_posting_claims(period_id,employee_id,run_id)
SELECT r.payroll_period_id,e.employee_id,r.id FROM payroll_runs r
JOIN payroll_run_employees e ON e.payroll_run_id=r.id
WHERE r.run_type='Regular' AND r.status='Posted' AND coalesce(r.input_snapshot->>'payrollGroup','Legacy') <> 'Monthly';
--> statement-breakpoint
CREATE FUNCTION claim_daily_payroll_posting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='Posted' AND NEW.run_type='Regular' AND coalesce(NEW.input_snapshot->>'payrollGroup','Legacy') <> 'Monthly'
     AND (TG_OP='INSERT' OR OLD.status<>'Posted') THEN
    IF NEW.input_snapshot ? 'branchScope' AND NOT EXISTS (SELECT 1 FROM payroll_run_employees WHERE payroll_run_id=NEW.id) THEN
      RAISE EXCEPTION 'Cannot post an empty branch payroll';
    END IF;
    INSERT INTO daily_payroll_posting_claims(period_id,employee_id,run_id)
      SELECT NEW.payroll_period_id,employee_id,NEW.id FROM payroll_run_employees WHERE payroll_run_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER claim_daily_payroll AFTER INSERT OR UPDATE OF status ON payroll_runs
FOR EACH ROW EXECUTE FUNCTION claim_daily_payroll_posting();
--> statement-breakpoint
DROP INDEX uq_payroll_run_posted_regular_period;
--> statement-breakpoint
CREATE UNIQUE INDEX uq_payroll_run_posted_regular_period ON payroll_runs
(payroll_period_id,(coalesce(input_snapshot->>'payrollGroup','Legacy')))
WHERE run_type='Regular' AND status='Posted' AND NOT (coalesce(input_snapshot->>'payrollGroup','Legacy')='Daily' AND input_snapshot ? 'branchScope');
--> statement-breakpoint
CREATE UNIQUE INDEX uq_daily_open_regular ON payroll_runs(payroll_period_id)
WHERE run_type='Regular' AND status NOT IN ('Void','Posted') AND input_snapshot->>'payrollGroup'='Daily';
