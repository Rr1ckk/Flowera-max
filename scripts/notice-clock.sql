-- Apply once to an isolated copy first. Execute DDL separately from DML.
CREATE TABLE flowera_notice_clock (
  job Utf8 NOT NULL, last_slot Uint64, busy_until Timestamp,
  last_start Timestamp, last_success Timestamp, state Utf8,
  PRIMARY KEY (job)
);
ALTER TABLE flowera_orders ADD COLUMN retry_count Uint64;
ALTER TABLE flowera_catalog_notices ADD COLUMN retry_count Uint64;

-- Never overwrite existing leases on rerun.
INSERT INTO flowera_notice_clock (job,last_slot,state)
VALUES ('catalog'u,0ul,'idle'u),('max'u,0ul,'idle'u);
