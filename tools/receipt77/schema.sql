CREATE TABLE pickup77 (
 id Utf8 NOT NULL, guest Utf8 NOT NULL, reviewer Utf8 NOT NULL,
 started Timestamp NOT NULL, phase Utf8 NOT NULL, receipt Utf8,
 total Uint64, calls Uint64 NOT NULL, PRIMARY KEY(id)
);
