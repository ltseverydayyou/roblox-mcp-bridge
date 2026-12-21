set -euo pipefail
node18_dir="$(mktemp -d)"
runtime_dir="$(mktemp -d -t android-runtime-smoke.XXXXXX)"
trap 'rm -rf "$node18_dir" "$runtime_dir"' EXIT
curl -fsSL https://nodejs.org/dist/v18.17.1/node-v18.17.1-linux-x64.tar.xz | tar -xJf - --no-same-owner --no-same-permissions --strip-components=1 -C "$node18_dir"
cp android-manager/runtime/package.json "$runtime_dir/package.json"
cp android-manager/runtime/main.mjs "$runtime_dir/main.mjs"
cp -R dist "$runtime_dir/dist"
npm install --prefix "$runtime_dir" --omit=dev --ignore-scripts --no-audit --no-fund --package-lock=false
node scripts/patch-android-runtime-deps.mjs "$runtime_dir"
"$node18_dir/bin/node" -e 'require(process.argv[1])' "$runtime_dir/node_modules/fast-uri"
set +e
timeout 6s "$node18_dir/bin/node" "$runtime_dir/main.mjs" 17683 "$runtime_dir/bridge.log" "$runtime_dir/status.txt" 127.0.0.1 "" "$runtime_dir/chatgpt-files" > "$runtime_dir/smoke.log" 2>&1
code=$?
set -e
cat "$runtime_dir/smoke.log"
if [ "$code" -ne 124 ]; then
  echo "Packaged Android bridge exited unexpectedly under Node 18.17.1 with code $code" >&2
  exit 1
fi
