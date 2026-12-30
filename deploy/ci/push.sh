#!/usr/bin/env bash
set -euo pipefail
branch=staging
if [[ $CHANNEL == production ]]; then branch=main; fi
[[ $CHANNEL == staging || $CHANNEL == production ]]
[[ ${GITHUB_REPOSITORY,,} == asaedrm/point && $GITHUB_REF == refs/heads/$branch ]]
export DOCKER_CONFIG
DOCKER_CONFIG=$(mktemp -d)
trap 'rm -rf "$DOCKER_CONFIG"' EXIT
docker load -i images.tar
printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
unset GH_TOKEN
for role in api web; do
  image="ghcr.io/asaedrm/point-$CHANNEL-$role"
  tag="$image:$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
  docker tag "cobrario-$role:$CHANNEL" "$tag"
  docker push "$tag" | tee "$RUNNER_TEMP/push.log"
  digest=$(sed -n 's/.*digest: \(sha256:[a-f0-9]*\) size:.*/\1/p' "$RUNNER_TEMP/push.log")
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
  echo "${role}_digest=$digest" >> "$GITHUB_OUTPUT"
  printf '%s · `%s@%s`\n' "$role" "$image" "$digest" >> "$GITHUB_STEP_SUMMARY"
done
