#!/bin/bash
set -e

USAGE="usage: deploy/switch.sh <user> <host> new|rollback [--confirm]"

CONFIRM=0
ARGS=()
for ARG in "$@"; do
    case "${ARG}" in
        --confirm) CONFIRM=1 ;;
        -*) echo "${USAGE}"; exit 1 ;;
        *) ARGS+=("${ARG}") ;;
    esac
done

REMOTE_USER=${ARGS[0]}
REMOTE_HOST=${ARGS[1]}
TARGET=${ARGS[2]}

if [ -z "${REMOTE_USER}" ] || [ -z "${REMOTE_HOST}" ] || [ "${#ARGS[@]}" -ne 3 ]; then
    echo "${USAGE}"
    exit 1
fi

ROOT=$(cd "$(dirname "$0")/.." && pwd)
REMOTE="${REMOTE_USER}@${REMOTE_HOST}"
LINK=/usr/lib/node_modules/homebridge-hydronic-heating
ROLLBACK_DIR=/home/debian/heating
SERVICE=homebridge
REQUIRED_UNITS=(homebridge boiler_relay_v2 heating_alarm)
WAIT_SECONDS="${WAIT_SECONDS:-60}"

case "${TARGET}" in
    new)
        VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "${ROOT}/package.json")
        if [ -z "${VERSION}" ]; then
            echo "no version found in package.json"
            exit 1
        fi
        DEST="/home/debian/hb-heating-plugin-${VERSION}"
        ;;
    rollback) DEST="${ROLLBACK_DIR}" ;;
    *)
        echo "${USAGE}"
        exit 1
        ;;
esac

if [ "${DEST}" = "${LINK}" ] || [ -z "${DEST}" ]; then
    echo "invalid destination"
    exit 1
fi

unit_active() { ssh "${REMOTE}" systemctl is-active --quiet "$1.service"; }
sctl() { ssh -t "${REMOTE}" sudo systemctl "$@"; }
point_link() { ssh -t "${REMOTE}" sudo ln -sfn "$1" "${LINK}"; }

print_checklist() {
    cat <<'CHECKLIST'
verify for about 15 minutes:
- Homebridge stays active and /var/lib/homebridge/homebridge.log has no stack traces or repeating errors.
- The Home app shows the same six thermostats with the same names and rooms, and their targets and modes match the saved redis values.
- heating/versions/hb-heating-plugin reads the new version, and /api/versions shows it.
- A Heating alarm sensor appears.
- Alarm test: flag one zone on the Alarms page with a lowest limit above its current temperature. The notification arrives on the phone. Clear the flag.
- Boost test: boost one zone, then end it. The valve opens and closes.
- heating/active/heartbeat and the zone control_value keys keep updating.
roll back with deploy/switch.sh <user> <host> rollback --confirm when Homebridge restarts more than twice, a thermostat is missing or wrong after 5 minutes, errors repeat in the log, or anything touches boiler_relay_v2.
CHECKLIST
}

check_preconditions() {
    FAILED=0
    for UNIT in "${REQUIRED_UNITS[@]}"; do
        if unit_active "${UNIT}"; then
            echo "ok: ${UNIT} is active"
        else
            echo "FAIL: ${UNIT} is not active"
            FAILED=1
        fi
    done
    BOOSTS=$(ssh "${REMOTE}" sh -s <<'REMOTE_SCRIPT'
set -e
set -f
keys=$(redis-cli --scan --pattern '/home/sensors/*/boost')
for key in ${keys}; do
    printf '%s %s\n' "${key}" "$(redis-cli --raw get "${key}")"
done
REMOTE_SCRIPT
)
    ACTIVE_BOOSTS=$(printf '%s\n' "${BOOSTS}" | grep ' true$' || true)
    if [ -n "${ACTIVE_BOOSTS}" ]; then
        echo "FAIL: a boost is active:"
        echo "${ACTIVE_BOOSTS}"
        FAILED=1
    else
        echo "ok: no boost is active"
    fi
    if ! ssh "${REMOTE}" "test -d '${DEST}'"; then
        echo "FAIL: ${DEST} is not on the device"
        FAILED=1
    else
        echo "ok: ${DEST} exists"
    fi
    if ! ssh "${REMOTE}" "test -L '${LINK}'"; then
        echo "FAIL: ${LINK} is not a symlink"
        FAILED=1
    else
        echo "ok: ${LINK} is a symlink"
    fi
    if [ "${FAILED}" != 0 ]; then
        echo "a precondition failed, nothing was changed"
        exit 1
    fi
}

wait_active() {
    sleep "${WAIT_SECONDS}"
    unit_active "${SERVICE}"
}

echo "plan for ${TARGET}:"
echo "- point ${LINK} at ${DEST}"
echo "- restart ${SERVICE}, then wait ${WAIT_SECONDS} seconds"
if [ "${TARGET}" = new ]; then
    echo "- if ${SERVICE} is not active after the wait, point the link back at its previous target and restart it"
fi
echo "- ${ROLLBACK_DIR} is never modified"

if [ "${TARGET}" = new ]; then
    check_preconditions
fi

if [ "${CONFIRM}" != 1 ]; then
    echo "nothing was changed, run again with --confirm to go ahead"
    exit 0
fi

PREVIOUS=
if [ "${TARGET}" = new ]; then
    PREVIOUS=$(ssh "${REMOTE}" readlink "${LINK}")
    if [ -z "${PREVIOUS}" ]; then
        echo "could not read the current target of ${LINK}, nothing was changed"
        exit 1
    fi
    if [ "${PREVIOUS}" = "${DEST}" ]; then
        echo "${LINK} already points at ${DEST}, nothing was changed"
        exit 1
    fi
    echo "previous target: ${PREVIOUS}"
else
    if ! ssh "${REMOTE}" "test -d '${DEST}'"; then
        echo "${DEST} is not on the device, nothing was changed"
        exit 1
    fi
fi

point_link "${DEST}"
sctl restart "${SERVICE}"

if wait_active; then
    echo "${SERVICE} is active on ${DEST}"
    print_checklist
    exit 0
fi

if [ "${TARGET}" = rollback ]; then
    echo "${SERVICE} is not active after the rollback, check the log on the device"
    exit 1
fi

echo "${SERVICE} is not active after ${WAIT_SECONDS} seconds, rolling back to ${PREVIOUS}"
point_link "${PREVIOUS}"
sctl restart "${SERVICE}"
if wait_active; then
    echo "${SERVICE} is active again on ${PREVIOUS}"
else
    echo "${SERVICE} is still not active on ${PREVIOUS}, check the log on the device"
fi
exit 1
