#!/bin/bash
set -e

USAGE="usage: deploy/preflight.sh [artifact dir]"

if [ "$#" -gt 1 ]; then
    echo "${USAGE}"
    exit 1
fi

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE="${NODE_IMAGE:-node:14}"
REDIS_IMAGE="${REDIS_IMAGE:-redis:5}"
HOMEBRIDGE_VERSION="${HOMEBRIDGE_VERSION:-1.1.7}"
START_TIMEOUT="${START_TIMEOUT:-120}"
SUFFIX=$$
NETWORK="preflight-${SUFFIX}"
REDIS_NAME="preflight-redis-${SUFFIX}"
HB_NAME="preflight-homebridge-${SUFFIX}"
THERMOSTATS=("Preflight One" "Preflight Two" "Preflight Three")
BOOSTS=("Preflight One Boost" "Preflight Two Boost")
NO_BOOST="Preflight Three Boost"

WORK=$(mktemp -d)
cleanup() {
    docker rm -f "${HB_NAME}" "${REDIS_NAME}" > /dev/null 2>&1 || true
    docker network rm "${NETWORK}" > /dev/null 2>&1 || true
    rm -rf "${WORK}"
}
trap cleanup EXIT

ARTIFACT=$1
if [ -z "${ARTIFACT}" ]; then
    ARTIFACT="${WORK}/artifact"
    echo "building the artifact"
    "${ROOT}/deploy/build.sh" "${ARTIFACT}"
fi
for ITEM in dist node_modules package.json config.schema.json; do
    if [ ! -e "${ARTIFACT}/${ITEM}" ]; then
        echo "${ARTIFACT} has no ${ITEM}"
        exit 1
    fi
done
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "${ARTIFACT}/package.json")

mkdir -p "${WORK}/homebridge" "${WORK}/storage"
cat > "${WORK}/storage/config.json" <<CONFIG
{
    "bridge": {
        "name": "Preflight",
        "username": "0E:00:00:00:00:01",
        "port": 51826,
        "pin": "031-45-154"
    },
    "platforms": [
        {
            "platform": "HydronicHeating",
            "name": "Hydronic Heating",
            "redis": {"host": "${REDIS_NAME}", "port": 6379},
            "thermostats": [
                {"name": "${THERMOSTATS[0]}", "path": "/home/sensors/preflight_one", "boostSwitch": true},
                {"name": "${THERMOSTATS[1]}", "path": "/home/sensors/preflight_two"},
                {"name": "${THERMOSTATS[2]}", "path": "/home/sensors/preflight_three", "boostSwitch": false}
            ]
        }
    ]
}
CONFIG

USER_ARGS=(--user "$(id -u):$(id -g)" -e HOME=/tmp)

echo "installing homebridge ${HOMEBRIDGE_VERSION} in ${IMAGE}"
docker run --rm "${USER_ARGS[@]}" -v "${WORK}/homebridge:/hb" -w /hb "${IMAGE}" \
    sh -c "npm init -y > /dev/null && npm install --no-audit --no-fund homebridge@${HOMEBRIDGE_VERSION}"

docker network create "${NETWORK}" > /dev/null
docker run -d --name "${REDIS_NAME}" --network "${NETWORK}" "${REDIS_IMAGE}" > /dev/null

echo "starting homebridge with the artifact"
docker run -d --name "${HB_NAME}" --network "${NETWORK}" "${USER_ARGS[@]}" \
    -v "${WORK}/homebridge:/hb:ro" \
    -v "${ARTIFACT}:/plugins/homebridge-hydronic-heating:ro" \
    -v "${WORK}/storage:/storage" \
    "${IMAGE}" /hb/node_modules/.bin/homebridge -U /storage -P /plugins > /dev/null

STARTED=0
for _ in $(seq "${START_TIMEOUT}"); do
    if docker logs "${HB_NAME}" 2>&1 | grep -q "is running on port"; then
        STARTED=1
        break
    fi
    if [ "$(docker inspect -f '{{.State.Running}}' "${HB_NAME}")" != true ]; then
        break
    fi
    sleep 1
done

sleep 3
docker logs "${HB_NAME}" > "${WORK}/homebridge.log" 2>&1 || true
FAILED=0

if [ "${STARTED}" = 1 ]; then
    echo "ok: homebridge started"
else
    echo "FAIL: homebridge did not start"
    FAILED=1
fi

if grep -Eqi "error|cannot find module|unhandled" "${WORK}/homebridge.log"; then
    echo "FAIL: the log contains errors:"
    grep -Ei "error|cannot find module|unhandled" "${WORK}/homebridge.log"
    FAILED=1
else
    echo "ok: no errors in the log"
fi

PAYLOAD=$(docker exec "${REDIS_NAME}" redis-cli --raw get heating/versions/hb-heating-plugin)
if [[ "${PAYLOAD}" == *"\"version\":\"${VERSION}\""* ]]; then
    echo "ok: heating/versions/hb-heating-plugin is ${PAYLOAD}"
else
    echo "FAIL: heating/versions/hb-heating-plugin is '${PAYLOAD}', expected version ${VERSION}"
    FAILED=1
fi

docker stop -t 20 "${HB_NAME}" > /dev/null
docker logs "${HB_NAME}" > "${WORK}/homebridge.log" 2>&1 || true
CACHE="${WORK}/storage/accessories/cachedAccessories"

for NAME in "${THERMOSTATS[@]}" "${BOOSTS[@]}" "Heating alarm"; do
    if grep -q "\"displayName\":\"${NAME}\"" "${CACHE}" 2> /dev/null; then
        echo "ok: registered ${NAME}"
    else
        echo "FAIL: ${NAME} is not registered"
        FAILED=1
    fi
done

if grep -q "\"displayName\":\"${NO_BOOST}\"" "${CACHE}" 2> /dev/null; then
    echo "FAIL: ${NO_BOOST} is registered although boostSwitch is false"
    FAILED=1
else
    echo "ok: no Boost accessory for the zone with boostSwitch false"
fi

if [ "${FAILED}" != 0 ]; then
    echo "homebridge log:"
    cat "${WORK}/homebridge.log"
    exit 1
fi
echo "preflight passed for ${VERSION} on homebridge ${HOMEBRIDGE_VERSION}"
