#!/bin/bash
set -euo pipefail

desktop_dir="$(cd "$(dirname "$0")" && pwd)"
# Keep the SDK and CMake's compiler_depend.ts files outside Metro's watch tree.
checkout_id="$(printf %s "$desktop_dir" | shasum -a 256 | cut -c1-16)"
build_dir="${MIDI8_BUILD_CACHE:-${TMPDIR:-/tmp}/midi8-vst3-$checkout_id}"
output_dir="$desktop_dir/build"
sdk_dir="$build_dir/deps/vst3sdk"
sdk_tag=v3.8.1_build_84
sdk_commit=3cdf9ca5d1f5b1b21e0a86832aa4abe55607bd96

if [[ "$(uname -s)" != Darwin ]]; then
  echo 'The midi8 desktop editor requires macOS.' >&2
  exit 1
fi

mkdir -p "$build_dir/deps"
if [[ ! -x "$desktop_dir/node_modules/.bin/esbuild" || "$desktop_dir/package-lock.json" -nt "$desktop_dir/node_modules/.package-lock.json" ]]; then
  npm ci --prefix "$desktop_dir" --no-audit --no-fund
fi
if [[ ! -d "$sdk_dir/.git" ]]; then
  git clone --depth 1 --branch "$sdk_tag" https://github.com/steinbergmedia/vst3sdk.git "$sdk_dir"
fi
if [[ "$(git -C "$sdk_dir" rev-parse HEAD)" != "$sdk_commit" ]]; then
  echo "Expected Steinberg VST 3 SDK $sdk_tag ($sdk_commit) in $sdk_dir." >&2
  exit 1
fi
git -C "$sdk_dir" submodule update --init --depth 1 base cmake pluginterfaces public.sdk

cmake_bin="${CMAKE:-$(command -v cmake || true)}"
if [[ -z "$cmake_bin" ]]; then
  cmake_bin="$build_dir/deps/tools/bin/cmake"
  if [[ ! -x "$cmake_bin" ]]; then
    python3 -m venv "$build_dir/deps/tools"
    "$build_dir/deps/tools/bin/python" -m pip install --disable-pip-version-check cmake==3.31.6
  fi
fi

"$cmake_bin" -S "$desktop_dir" -B "$build_dir" -G "Unix Makefiles" \
  -DCMAKE_BUILD_TYPE=Release "-DCMAKE_OSX_ARCHITECTURES=${MIDI8_ARCHS:-arm64;x86_64}"
"$cmake_bin" --build "$build_dir" --target validate --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-6}"
mkdir -p "$output_dir"
/usr/bin/ditto "$build_dir/midi8.vst3" "$output_dir/midi8.vst3"
/usr/bin/codesign --verify --strict "$output_dir/midi8.vst3"
# LUNA detects a changed bundle by the timestamp on its outer directory.
touch "$output_dir/midi8.vst3"
echo "Built $output_dir/midi8.vst3"
