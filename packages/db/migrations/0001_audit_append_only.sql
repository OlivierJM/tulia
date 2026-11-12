-- Audit events are append-only (Part E.3): reject UPDATE and DELETE at the database level.
CREATE OR REPLACE FUNCTION keelson_audit_events_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION keelson_audit_events_immutable();
