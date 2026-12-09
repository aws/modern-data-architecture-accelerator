#!/bin/bash
#
# Creates the asset folders the AWS Solutions build collects. MDAA ships as npm packages and
# publishes no CloudFormation template, so both folders hold only a README.
#
# Usage: ./build-s3-dist.sh [bucket] [solution-name] [version]
# The arguments follow the Solutions pipeline's calling convention and are not used.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
template_dist_dir="$SCRIPT_DIR/global-s3-assets"
build_dist_dir="$SCRIPT_DIR/regional-s3-assets"

rm -rf "$template_dist_dir" "$build_dist_dir"
mkdir -p "$template_dist_dir" "$build_dist_dir"

readme="This folder is intentionally empty: MDAA is delivered as npm packages and publishes no CloudFormation template."
echo "$readme" >"$template_dist_dir/README.txt"
echo "$readme" >"$build_dist_dir/README.txt"

echo "Created $template_dist_dir and $build_dist_dir"
