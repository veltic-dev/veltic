#!/bin/sh
set -eu
: "${DATABASE_URL:?DATABASE_URL is required}"
pnpm -F @veltic/db migrate
exec pnpm -F @veltic/api start
