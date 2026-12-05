-- Prisma writes DateTime values as UTC into "timestamp" columns. Pin the
-- database session time zone to UTC so database-side defaults and any SQL
-- using now() agree with Prisma, whatever the server's local time zone is.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC');
END
$$;
