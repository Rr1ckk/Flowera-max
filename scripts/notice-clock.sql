-- Apply via migrate-notice-clock.mjs to an isolated copy first. Execute DDL separately from DML.
CREATE TABLE IF NOT EXISTS flowera_notice_clock (
  job Utf8 NOT NULL, last_slot Uint64, busy_until Timestamp,
  last_start Timestamp, last_success Timestamp, state Utf8,
  PRIMARY KEY (job)
);
ALTER TABLE flowera_orders ADD COLUMN retry_count Uint64;
ALTER TABLE flowera_catalog_notices ADD COLUMN retry_count Uint64;

-- Never overwrite existing leases on rerun.
INSERT INTO flowera_notice_clock (job,last_slot,state)
SELECT 'catalog'u AS job,0ul AS last_slot,'idle'u AS state FROM (SELECT 1 AS marker) AS candidate
WHERE NOT EXISTS (SELECT job FROM flowera_notice_clock WHERE job='catalog'u);
INSERT INTO flowera_notice_clock (job,last_slot,state)
SELECT 'max'u AS job,0ul AS last_slot,'idle'u AS state FROM (SELECT 1 AS marker) AS candidate
WHERE NOT EXISTS (SELECT job FROM flowera_notice_clock WHERE job='max'u);
