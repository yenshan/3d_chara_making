#!/bin/bash
# NVIDIA sample motions for local evaluation. Keep them out of the repository.
set -eu
cd "$(dirname "$0")/.."
dest=third_party/motionbricks-mlx/checkpoints/motions/soma/jump
ref=54fc563aeaaf819a753d72cc9fdc6713989cdd43
mkdir -p "$dest"
for clip in 0_75m_R_102__A416 0_75m_R_103__A416; do
  name="jump_over_obstacle_$clip.bvh"
  file="$dest/$name"
  if [ -s "$file" ] && grep -q '^MOTION' "$file"; then continue; fi
  curl -L --fail --retry 2 -sS "https://media.githubusercontent.com/media/NVlabs/motionbricks/$ref/assets/motions/soma/jump/$name" -o "$file.tmp"
  grep -q '^MOTION' "$file.tmp" || { echo "Invalid BVH: $name" >&2; exit 1; }
  mv "$file.tmp" "$file"
done
