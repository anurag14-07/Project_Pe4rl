#!/bin/sh
# Runs once, when the osquest_postgres_data volume is first initialized
# (the postgres image entrypoint executes /docker-entrypoint-initdb.d/* only
# against an empty data directory). POSTGRES_DB (osquest_dev) is created by
# the image itself; this script adds the separate integration-test database.
# Recreate both databases later with `pnpm db:reset:local`.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-'EOSQL'
SELECT 'CREATE DATABASE "osquest_test" OWNER "osquest"'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'osquest_test')\gexec
EOSQL
