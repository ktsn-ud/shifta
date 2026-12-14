#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

case "${1:-}" in
  ''|--db-only|--setup-only|--run-only) ;;
  *) printf 'Usage: bash scripts/local-dev/start.sh [--db-only|--setup-only|--run-only]\n' >&2; exit 2 ;;
esac

cd -- "$(dirname -- "$0")/../.."

# Resolve Docker's context before creating or reading credentials. Pin Compose to
# the checked socket so a context switch cannot redirect the database password.
if [[ -z "${DOCKER_CONTEXT:-}" && -n "${DOCKER_HOST:-}" ]]; then
  docker_host="$DOCKER_HOST"
else
  docker_host="$(env -u DOCKER_HOST docker context inspect --format '{{.Endpoints.docker.Host}}')"
fi
if [[ "$docker_host" != unix:///* || ! -S "${docker_host#unix://}" ]]; then
  printf 'Shifta local development requires a local Docker Unix socket. Select a local Docker context and try again.\n' >&2
  exit 1
fi
local_docker=(env -u DOCKER_CONTEXT -u DOCKER_HOST -u DOCKER_TLS -u DOCKER_TLS_VERIFY -u DOCKER_CERT_PATH docker --host "$docker_host")

credentials_file=.env.shifta-local
# Open the credentials file without following symlinks and keep its contents within the script.
credentials="$(node --input-type=module - "$credentials_file" <<'NODE'
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';

const path = process.argv[2];
const fields = ['SHIFTA_LOCAL_POSTGRES_PASSWORD', 'AUTH_SECRET', 'SHIFTA_DEV_LOGIN_TOKEN'];
try {
  const contents = fields.map((field) => `${field}=${randomBytes(32).toString('hex')}\n`).join('');
  writeFileSync(path, contents, { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}

const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
try {
  const stat = fstatSync(fd);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600) {
    throw new Error(`${path} must be a regular file owned by the current user with permissions 600`);
  }
  process.stdout.write(readFileSync(fd, 'utf8'));
} finally {
  closeSync(fd);
}
NODE
)"

# Parse the generated file as data so an edited file cannot execute shell code.
{
  IFS= read -r password_line
  IFS= read -r secret_line
  IFS= read -r token_line
} <<< "$credentials"
unset credentials
if [[ ! "$password_line" =~ ^SHIFTA_LOCAL_POSTGRES_PASSWORD=[a-f0-9]{64}$ ||
      ! "$secret_line" =~ ^AUTH_SECRET=[a-f0-9]{64}$ ||
      ! "$token_line" =~ ^SHIFTA_DEV_LOGIN_TOKEN=[a-f0-9]{64}$ ]]; then
  printf 'Invalid local development credentials file: %s\n' "$credentials_file" >&2
  exit 1
fi

export SHIFTA_LOCAL_POSTGRES_PASSWORD="${password_line#*=}"
project="shifta-local-$(node -p 'require("node:crypto").createHash("sha256").update(process.cwd()).digest("hex").slice(0, 12)')"
compose=("${local_docker[@]}" compose --env-file /dev/null --project-name "$project" -f scripts/local-dev/compose.yml)
"${compose[@]}" up -d --wait db

if [[ "${1:-}" == --db-only ]]; then
  exit 0
fi

export DATABASE_URL="postgresql://shifta_dev:${SHIFTA_LOCAL_POSTGRES_PASSWORD}@127.0.0.1:55432/shifta_dev"
unset SHIFTA_LOCAL_POSTGRES_PASSWORD
export NODE_ENV=development SHIFTA_LOCAL_DEV=1 AUTH_URL=http://localhost:3000
export AUTH_SECRET="${secret_line#*=}" SHIFTA_DEV_LOGIN_TOKEN="${token_line#*=}"

if [[ "${1:-}" == --run-only ]]; then
  if [[ ! -f lib/generated/prisma/client.ts ]]; then
    printf 'Prisma Client is missing. Run setup before using --run-only.\n' >&2
    exit 1
  fi
else
  pnpm exec prisma generate
  pnpm exec prisma migrate deploy
  # Compose still needs a value for interpolation when resolving the running service.
  SHIFTA_LOCAL_POSTGRES_PASSWORD="${password_line#*=}" "${compose[@]}" exec -T db \
    psql -U shifta_dev -d shifta_dev -v ON_ERROR_STOP=1 < scripts/local-dev/seed.sql
fi

if [[ "${1:-}" == --setup-only ]]; then
  exit 0
fi

exec pnpm dev --hostname 127.0.0.1 --port 3000
