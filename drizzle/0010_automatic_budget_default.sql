-- 0002's historical seed is immutable. Change it only when that row was inserted
-- in this same migration transaction; existing installations may intentionally
-- have chosen 50 and must retain their configured budget.
UPDATE budget_settings
SET daily_requests = 250
WHERE bucket = 'automatic'
  AND daily_requests = 50
  AND xmin = pg_current_xact_id()::text::xid;
