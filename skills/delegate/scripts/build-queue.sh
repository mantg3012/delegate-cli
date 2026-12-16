#!/bin/zsh
# One heavy Xcode job at a time on this Mac: build-queue.sh <xcodebuild arguments>. Prefer `devlock build`.
exec devlock run build --max 30 -- xcodebuild "$@"
