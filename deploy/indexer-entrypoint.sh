#!/bin/sh
# Starts the indexer as the unprivileged `node` user. A host volume mounted at
# /data (Railway volumes, other hosts' disks) is owned by root, so when started as root this
# hands /data to `node` and drops privileges before running anything else.
set -eu
if [ "$(id -u)" = 0 ]; then
  mkdir -p /data
  chown -R node:node /data
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
