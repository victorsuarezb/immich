# Immich with folder permissions (personal fork)

This branch (`folder-permissions`) is a personal fork of [Immich](https://github.com/immich-app/immich).
It is not supported by the Immich team. Please do not report problems with it upstream.

- `.fork/BASE` is the upstream release this branch is built on.
- `.github/workflows/fork-build.yml` rebases the branch onto new upstream releases,
  runs the server unit tests and publishes `ghcr.io/victorsuarezb/immich-server:<version>-fp` for linux/amd64 and linux/arm64.

Source code for the running version is this branch, as required by the AGPL-3.0 license.
