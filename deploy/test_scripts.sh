#!/bin/bash
set -u

SRC=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "${TMP}"' EXIT

STUBS="${TMP}/stubs"
STATE="${TMP}/state"
LOG="${TMP}/calls.log"
TREE="${TMP}/tree"
mkdir -p "${STUBS}" "${STATE}" "${TREE}/deploy"

cat > "${STUBS}/ssh" <<'STUB'
#!/bin/bash
ARGS=()
for ARG in "$@"; do
    [ "${ARG}" = -t ] || ARGS+=("${ARG}")
done
HOST=${ARGS[0]}
CMD="${ARGS[*]:1}"
echo "ssh ${CMD}" >> "${CALLS_LOG}"
if [ "${HOST}" != tester@stub-host ]; then
    echo "unexpected host ${HOST}" >> "${CALLS_LOG}"
    exit 98
fi
case "${CMD}" in
    "sh -s"*)
        INPUT=$(cat)
        echo "stdin: ${INPUT}" >> "${CALLS_LOG}"
        if [[ "${INPUT}" == *"/boost"* ]] && [[ "${INPUT}" != *"target_temperature"* ]]; then
            cat "${STUB_STATE}/boosts"
        fi
        ;;
    "mkdir '"*)
        cat > /dev/null
        touch "${STUB_STATE}/exists"
        ;;
    "test ! -e"*) [ ! -e "${STUB_STATE}/exists" ] ;;
    "test -d"*) [ ! -e "${STUB_STATE}/nodirs" ] ;;
    "test -L"*) exit 0 ;;
    "readlink"*) cat "${STUB_STATE}/link" ;;
    "sudo ln -sfn"*) echo "${ARGS[4]}" > "${STUB_STATE}/link" ;;
    "systemctl is-active --quiet homebridge.service")
        ! grep -qx homebridge "${STUB_STATE}/inactive" && [ "$(cat "${STUB_STATE}/link")" != "$(cat "${STUB_STATE}/bad_link")" ]
        ;;
    "systemctl is-active --quiet "*)
        UNIT=${ARGS[4]%.service}
        ! grep -qx "${UNIT}" "${STUB_STATE}/inactive"
        ;;
    "sudo -u homebridge node"*) [ ! -e "${STUB_STATE}/require_fails" ] ;;
esac
STUB

cat > "${STUBS}/scp" <<'STUB'
#!/bin/bash
echo "scp $*" >> "${CALLS_LOG}"
DEST=${*: -1}
for ARG in "$@"; do
    case "${ARG}" in
        stub-host:*|tester@stub-host:*) echo data > "${DEST}/$(basename "${ARG#*:}")" ;;
    esac
done
STUB

cat > "${STUBS}/rsync" <<'STUB'
#!/bin/bash
echo "rsync $*" >> "${CALLS_LOG}"
exit 99
STUB

cat > "${TREE}/deploy/fake_build.sh" <<'STUB'
#!/bin/bash
mkdir -p "$1/dist" "$1/node_modules"
echo '{}' > "$1/package.json"
echo '{}' > "$1/config.schema.json"
echo 'module.exports = 1' > "$1/dist/index.js"
STUB

chmod +x "${STUBS}"/* "${TREE}/deploy/fake_build.sh"
cp "${SRC}/deploy.sh" "${SRC}/package.json" "${TREE}/"
cp "${SRC}/deploy/switch.sh" "${TREE}/deploy/"

export PATH="${STUBS}:${PATH}"
export CALLS_LOG="${LOG}"
export STUB_STATE="${STATE}"
export WAIT_SECONDS=0
export BUILD_SCRIPT="${TREE}/deploy/fake_build.sh"

VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "${SRC}/package.json")
NEW_DIR="/home/debian/hb-heating-plugin-${VERSION}"
OLD_DIR=/home/debian/heating
HOST=tester@stub-host

FAILURES=0
PASSES=0

reset() {
    rm -rf "${STATE}" "${TREE}/.backups"
    mkdir -p "${STATE}"
    : > "${LOG}"
    echo "${OLD_DIR}" > "${STATE}/link"
    echo "/nonexistent" > "${STATE}/bad_link"
    : > "${STATE}/inactive"
    : > "${STATE}/boosts"
    printf '/home/sensors/a/boost false\n/home/sensors/b/boost false\n' > "${STATE}/boosts"
}

check() {
    if eval "$2"; then
        PASSES=$((PASSES + 1))
    else
        FAILURES=$((FAILURES + 1))
        echo "FAIL: $1"
    fi
}

calls() { grep -c -- "$1" "${LOG}"; }
no_calls() { ! grep -q -- "$1" "${LOG}"; }

run() { "$@" > "${TMP}/out.txt" 2>&1; echo $? > "${TMP}/rc.txt"; }
rc() { cat "${TMP}/rc.txt"; }

reset
run "${TREE}/deploy.sh" tester stub-host
check "deploy succeeds" '[ "$(rc)" = 0 ]'
check "deploy creates the new folder" 'grep -q "mkdir .${NEW_DIR}." "${LOG}"'
check "deploy backs up without the log" 'grep -q -- "--exclude=homebridge.log" "${LOG}"'
check "deploy backs up the redis keys" 'grep -q "heating/\*" "${LOG}" && grep -q "/home/sensors/\*/boost" "${LOG}"'
check "deploy copies two backups locally" '[ "$(ls "${TREE}/.backups" | wc -l)" -eq 2 ]'
check "deploy checks the plugin as homebridge" 'grep -q "sudo -u homebridge node -e .*require(.${NEW_DIR}.)" "${LOG}"'
check "deploy restarts nothing" 'no_calls "systemctl"'
check "deploy leaves the symlink alone" 'no_calls "ln -s"'
check "deploy never names the rollback folder" 'no_calls "${OLD_DIR}"'
check "deploy removes nothing on the device" 'no_calls " rm " && no_calls " mv "'
check "deploy calls no rsync" 'no_calls "^rsync"'

reset
touch "${STATE}/exists"
run "${TREE}/deploy.sh" tester stub-host
check "deploy refuses an existing folder" '[ "$(rc)" != 0 ]'
check "deploy backs up nothing when it refuses" 'no_calls "tar -czf" && no_calls "^scp"'

reset
touch "${STATE}/require_fails"
run "${TREE}/deploy.sh" tester stub-host
check "deploy fails when the plugin does not load" '[ "$(rc)" != 0 ]'

run "${TREE}/deploy.sh" tester
check "deploy needs a host" '[ "$(rc)" = 1 ]'

reset
run "${TREE}/deploy/switch.sh" tester stub-host new
check "dry run exits 0" '[ "$(rc)" = 0 ]'
check "dry run changes nothing" 'no_calls "ln -sfn" && no_calls "restart"'
check "dry run says nothing was changed" 'grep -q "nothing was changed" "${TMP}/out.txt"'

reset
echo "/home/sensors/b/boost true" >> "${STATE}/boosts"
run "${TREE}/deploy/switch.sh" tester stub-host new --confirm
check "an active boost blocks the switch" '[ "$(rc)" = 1 ] && no_calls "ln -sfn" && no_calls "restart"'

for UNIT in homebridge boiler_relay_v2 heating_alarm; do
    reset
    echo "${UNIT}" > "${STATE}/inactive"
    run "${TREE}/deploy/switch.sh" tester stub-host new --confirm
    check "inactive ${UNIT} blocks the switch" '[ "$(rc)" = 1 ] && no_calls "ln -sfn" && no_calls "restart"'
done

reset
run "${TREE}/deploy/switch.sh" tester stub-host new --confirm
check "switch succeeds" '[ "$(rc)" = 0 ]'
check "switch points the link at the new folder" '[ "$(cat "${STATE}/link")" = "${NEW_DIR}" ]'
check "switch restarts homebridge once" '[ "$(calls "systemctl restart homebridge")" = 1 ]'
check "switch records the previous target" 'grep -q "previous target: ${OLD_DIR}" "${TMP}/out.txt"'
check "switch prints the checklist" 'grep -q "verify for about 15 minutes" "${TMP}/out.txt"'
check "switch never touches the rollback folder" 'no_calls " rm " && no_calls " mv "'

reset
echo "${NEW_DIR}" > "${STATE}/bad_link"
run "${TREE}/deploy/switch.sh" tester stub-host new --confirm
check "a dead homebridge fails the switch" '[ "$(rc)" = 1 ]'
check "a dead homebridge rolls the link back" '[ "$(cat "${STATE}/link")" = "${OLD_DIR}" ]'
check "a dead homebridge restarts twice" '[ "$(calls "systemctl restart homebridge")" = 2 ]'

reset
echo "${NEW_DIR}" > "${STATE}/link"
run "${TREE}/deploy/switch.sh" tester stub-host rollback
check "rollback dry run changes nothing" '[ "$(rc)" = 0 ] && no_calls "ln -sfn" && no_calls "restart"'
run "${TREE}/deploy/switch.sh" tester stub-host rollback --confirm
check "rollback points the link at the old folder" '[ "$(rc)" = 0 ] && [ "$(cat "${STATE}/link")" = "${OLD_DIR}" ]'
check "rollback restarts homebridge" '[ "$(calls "systemctl restart homebridge")" = 1 ]'

reset
echo "${NEW_DIR}" > "${STATE}/link"
echo "/home/sensors/b/boost true" > "${STATE}/boosts"
run "${TREE}/deploy/switch.sh" tester stub-host rollback --confirm
check "rollback ignores an active boost" '[ "$(rc)" = 0 ]'

run "${TREE}/deploy/switch.sh" tester stub-host sideways
check "an unknown target is rejected" '[ "$(rc)" = 1 ]'

echo "${PASSES} passed, ${FAILURES} failed"
[ "${FAILURES}" = 0 ]
