# --- UI: the Angular bundle (the same on every platform, so built on the build machine's platform) ---
FROM --platform=$BUILDPLATFORM oven/bun:1.5.0-debian AS ui
WORKDIR /app
COPY package.json bun.lock ./
COPY web/package.json ./web/
RUN bun install --frozen-lockfile
COPY web/ ./web/
# `--bun` runs the Angular CLI on Bun instead of Node (same output); angular.json writes the bundle to /app/public.
RUN bun --bun run --cwd web build

# --- Build: self-contained server executable with the UI embedded, compiled ahead of time ---
# `bun compile` only builds for the platform it runs on, so this stage runs on the image's platform: natively in a
# single-platform build, under emulation for the other platform of a multi-platform build (slow). The release workflow
# builds the executables on runners of both architectures instead and uses the `prebuilt` target below.
# Debian (glibc) on purpose: the executable embeds this Bun's runtime, and a musl one cannot start on the Debian image.
FROM oven/bun:1.5.0-debian AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY web/package.json ./web/
# The server's packages only (the UI comes from the stage above); dev ones included – the build type-checks.
RUN bun install --frozen-lockfile --filter releasewatcher
COPY --from=ui /app/public ./public
COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
# Embedded for `releasewatcher --install` (src/install.ts).
COPY deploy ./deploy
COPY .env.example ./
# Version shown in the UI (the release workflow passes the Git tag); empty = package.json.
ARG VERSION=
# Empty = this platform: bun-linux-x64 (needs a CPU with AVX2 – Haswell, 2013, and newer) or bun-linux-arm64.
# bun-linux-x64-baseline (on an x64 machine) runs on older x64 CPUs too.
ARG TARGET=
RUN bun scripts/build-executable.ts ${TARGET:+--target=$TARGET} --outfile=dist/releasewatcher ${VERSION:+--version=$VERSION}

# --- Runtime: the executable + OpenSSH client (used to reach the Proxmox node) ---
FROM debian:trixie-slim AS runtime
# Same UID/GID as the distroless "nonroot" user used before, so existing /data volumes stay writable.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-client ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid 65532 nonroot \
 && useradd --uid 65532 --gid 65532 --create-home --shell /usr/sbin/nologin nonroot \
 && mkdir /data \
 && chown nonroot:nonroot /data
ENV PORT=8080 \
    DATABASE_PATH=/data/releasewatcher.db
WORKDIR /app
USER nonroot
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["/app/releasewatcher"]

# --- Image of an executable built beforehand: `docker build --target prebuilt` ---
# The release workflow puts the executables into docker-bin/<arch>[<variant>]/releasewatcher (amd64, arm64,
# amd64-baseline), so a multi-platform image needs no emulated compilation.
FROM runtime AS prebuilt
ARG TARGETARCH
ARG VARIANT=
COPY docker-bin/${TARGETARCH}${VARIANT}/releasewatcher ./releasewatcher

# --- Default: the executable built above ---
FROM runtime
COPY --from=build /app/dist/releasewatcher ./releasewatcher
