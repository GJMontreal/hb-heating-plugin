#!/bin/bash
set -e

USAGE="usage: deploy/build.sh <output dir>"

OUT=$1
if [ -z "${OUT}" ] || [ "$#" -gt 1 ]; then
    echo "${USAGE}"
    exit 1
fi

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE="${NODE_IMAGE:-node:14}"

WORK=$(mktemp -d)
trap 'rm -rf "${WORK}"' EXIT

cd "${ROOT}"
cp -R package.json package-lock.json tsconfig.json config.schema.json src "${WORK}/"

docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "${WORK}:/build" -w /build "${IMAGE}" \
    sh -c 'npm ci --no-audit --no-fund && npm run build && npm prune --production'

VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)
COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
if [ "${COMMIT}" != unknown ] && [ -n "$(git status --porcelain 2>/dev/null)" ]; then
    COMMIT="${COMMIT}-dirty"
fi

mkdir -p "${OUT}"
cp -R "${WORK}/dist" "${WORK}/node_modules" "${WORK}/package.json" "${WORK}/config.schema.json" "${OUT}/"
printf '{"version": "%s", "commit": "%s"}\n' "${VERSION}" "${COMMIT}" > "${OUT}/build_info.json"
chmod -R u=rwX,go=rX "${OUT}"
