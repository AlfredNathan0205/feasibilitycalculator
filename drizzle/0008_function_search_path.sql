-- Pin the search_path of the trigger functions so they cannot be hijacked by a
-- same-named object in another schema (Supabase security advisor 0011). The
-- function bodies use only built-in operators, so an empty path is safe.
ALTER FUNCTION audit_events_block_mutation() SET search_path = '';
--> statement-breakpoint
ALTER FUNCTION niche_assessments_freeze_result() SET search_path = '';
--> statement-breakpoint
ALTER FUNCTION niche_frameworks_freeze_payload() SET search_path = '';
