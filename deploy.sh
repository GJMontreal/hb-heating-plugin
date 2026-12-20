#!/bin/bash
set -e

REMOTE_USER=$1
REMOTE_HOST=$2

if [ -z "${REMOTE_USER}" ] || [ -z "${REMOTE_HOST}" ] || [ "$#" -gt 2 ]; then
    echo "usage: ./deploy.sh <user> <host>"
    exit 1
fi

ROOT=$(cd "$(dirname "$0")" && pwd)
cd "${ROOT}"

REMOTE="${REMOTE_USER}@${REMOTE_HOST}"
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)
if [ -z "${VERSION}" ]; then
    echo "no version found in package.json"
    exit 1
fi

HOME_DIR=/home/debian
STATE_DIR=/var/lib/homebridge
BACKUP_DIR="${HOME_DIR}/backups"
INSTALL_DIR="${HOME_DIR}/hb-heating-plugin-${VERSION}"
LOCAL_BACKUPS="${ROOT}/.backups"
BUILD_SCRIPT="${BUILD_SCRIPT:-${ROOT}/deploy/build.sh}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
STATE_BACKUP="${BACKUP_DIR}/homebridge-${STAMP}.tar.gz"
REDIS_BACKUP="${BACKUP_DIR}/redis-${STAMP}.txt"

if [ "${INSTALL_DIR}" = "${HOME_DIR}/heating" ]; then
    echo "refusing to deploy over ${HOME_DIR}/heating"
    exit 1
fi

if ! ssh "${REMOTE}" "test ! -e '${INSTALL_DIR}'"; then
    echo "${INSTALL_DIR} exists or the device is unreachable, nothing was changed"
    exit 1
fi

STAGE=$(mktemp -d)
trap 'rm -rf "${STAGE}"' EXIT

echo "building ${VERSION} in a node:14 container"
"${BUILD_SCRIPT}" "${STAGE}/artifact"
for ITEM in dist node_modules package.json config.schema.json; do
    if [ ! -e "${STAGE}/artifact/${ITEM}" ]; then
        echo "the build produced no ${ITEM}"
        exit 1
    fi
done
COPYFILE_DISABLE=1 tar -czf "${STAGE}/artifact.tgz" -C "${STAGE}/artifact" .

echo "backing up ${STATE_DIR} to ${STATE_BACKUP}"
ssh "${REMOTE}" "mkdir -p -m 700 '${BACKUP_DIR}'"
ssh -t "${REMOTE}" "sudo tar -czf '${STATE_BACKUP}' --exclude=homebridge.log -C '$(dirname "${STATE_DIR}")' '$(basename "${STATE_DIR}")' || [ \$? -eq 1 ]"
ssh -t "${REMOTE}" "sudo chown '${REMOTE_USER}' '${STATE_BACKUP}' && chmod 600 '${STATE_BACKUP}'"
ssh "${REMOTE}" "tar -tzf '${STATE_BACKUP}' > /dev/null"

echo "saving redis values to ${REDIS_BACKUP}"
ssh "${REMOTE}" sh -s -- "${REDIS_BACKUP}" <<'REMOTE_SCRIPT'
set -e
set -f
out=$1
umask 077
: > "${out}"
for pattern in 'heating/*' '/home/sensors/*/boost' '/home/sensors/*/target_temperature' '/home/sensors/*/target_heatingcooling_state'; do
    keys=$(redis-cli --scan --pattern "${pattern}")
    for key in ${keys}; do
        type=$(redis-cli type "${key}")
        if [ "${type}" = string ]; then
            value=$(redis-cli --raw get "${key}")
        else
            value="(type ${type})"
        fi
        printf '%s\t%s\n' "${key}" "${value}" >> "${out}"
    done
done
[ -s "${out}" ]
REMOTE_SCRIPT

echo "copying the backups to ${LOCAL_BACKUPS}"
mkdir -p "${LOCAL_BACKUPS}"
chmod 700 "${LOCAL_BACKUPS}"
scp -p "${REMOTE}:${STATE_BACKUP}" "${REMOTE}:${REDIS_BACKUP}" "${LOCAL_BACKUPS}/"
for FILE in "${STATE_BACKUP}" "${REDIS_BACKUP}"; do
    LOCAL_FILE="${LOCAL_BACKUPS}/$(basename "${FILE}")"
    if [ ! -s "${LOCAL_FILE}" ]; then
        echo "${LOCAL_FILE} is missing or empty"
        exit 1
    fi
    chmod 600 "${LOCAL_FILE}"
done

echo "copying the artifact to ${INSTALL_DIR}"
ssh "${REMOTE}" "mkdir '${INSTALL_DIR}' && tar -xzf - --no-same-owner -C '${INSTALL_DIR}' && chmod -R go+rX '${INSTALL_DIR}'" < "${STAGE}/artifact.tgz"

echo "loading the plugin as the homebridge user"
ssh -t "${REMOTE}" "sudo -u homebridge node -e \"require('${INSTALL_DIR}')\""

echo "staged ${INSTALL_DIR}, nothing was restarted"
echo "backups are in ${LOCAL_BACKUPS}"
echo "to switch run deploy/switch.sh ${REMOTE_USER} ${REMOTE_HOST} new"
