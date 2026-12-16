#!/bin/zsh
# One Xcode build at a time on this Mac: build-queue.sh <xcodebuild arguments>
exec lockf -k /tmp/xcodebuild-queue.lock xcodebuild "$@"
