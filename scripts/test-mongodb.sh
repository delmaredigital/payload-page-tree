#!/bin/sh
# Runs the tests that use a database on a throwaway MongoDB of our own, on a free port, and stops it afterwards.
# Takes `mongod` from the path, or from MONGOD. A replica set, which has transactions, unless STANDALONE is set.
# PAYLOAD_MAJOR=4 runs them on Payload 4, and PAYLOAD_MAJOR=3-minimum on the oldest Payload 3 this plugin takes.
set -eu
[ "${PAYLOAD_MAJOR:-}" != 3-minimum ] || node scripts/install-payload-minimum.mjs
dir=$(mktemp -d "${TMPDIR:-/tmp}/payload-page-tree-mongodb.XXXXXX")
port=$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
url="mongodb://127.0.0.1:$port"
mkdir "$dir/data"
replica="--replSet rs0"
[ -z "${STANDALONE:-}" ] || replica=""
"${MONGOD:-mongod}" --dbpath "$dir/data" --port "$port" --bind_ip 127.0.0.1 --nounixsocket --wiredTigerCacheSizeGB 1 $replica >"$dir/log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null; wait "$server" 2>/dev/null || true' EXIT
# Waits until it answers, and until it takes writes. The driver comes with Payload's adapter.
HOST="127.0.0.1:$port" STANDALONE="${STANDALONE:-}" node -e "
  const { MongoClient } = require(require.resolve('mongoose', { paths: [require('fs').realpathSync('node_modules/@payloadcms/db-mongodb')] })).mongo
  const { HOST, STANDALONE } = process.env
  const run = async () => {
    const client = await new MongoClient('mongodb://' + HOST, { directConnection: true, serverSelectionTimeoutMS: 30000 }).connect()
    const admin = client.db('admin')
    if (!STANDALONE) await admin.command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: HOST }] } })
    while (!(await admin.command({ hello: 1 })).isWritablePrimary) await new Promise((done) => setTimeout(done, 100))
    await client.close()
  }
  run().catch((error) => { console.error(error); process.exit(1) })
"
[ -n "${STANDALONE:-}" ] || url="$url/?replicaSet=rs0"
MONGODB_URL="$url" PAYLOAD_DISABLE_DEPENDENCY_CHECKER=true npx vitest run tests/payload --testTimeout=30000 --hookTimeout=60000 "$@"
