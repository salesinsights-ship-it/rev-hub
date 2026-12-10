-- Sign-in rate limits kept in the database (audit finding, 2 December 2026): the limit was held in each server
-- copy's memory, so on Vercel every new copy started with a clean slate and copies did not share counts.
-- Additive only: one new table, nothing else changes. Rows are tiny and are overwritten in place.
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  key           VARCHAR(512) NOT NULL PRIMARY KEY,
  count         INTEGER NOT NULL,
  last_request  BIGINT NOT NULL
);
