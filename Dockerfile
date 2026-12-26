# VICE and 64tass are built from pinned release sources: Ubuntu 24.04 ships VICE 3.7.1 and 64tass 1.59, while the
# knowledge registry names VICE 3.11 (doc/knowledge/sources.md, code VICE) and the gamedev tests need 64tass 1.60.
# The build stage keeps compilers and generators out of the final image. This image build is verified only by
# .github/workflows/docker-build.yaml and by the knowledge-vice job of build-and-test.yaml, which builds it from the
# checked-out commit (it has not been built locally).
FROM ubuntu:24.04 AS tools

ARG VICE_VERSION=3.11
ARG VICE_SHA256=e1a01e74b277e651b18a15a51d9a9c635bc976ce76ce678ca0009a1739250c96
ARG TASS_VERSION=1.60.3243
ARG TASS_SHA256=9d83be3d23a2c55e085b7c7a7856c2f96080447ea120a6a8c21a217ed76427f0

RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential pkg-config flex bison texinfo dos2unix xa65 zlib1g-dev libpng-dev \
      ca-certificates curl unzip file && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /build

# VICE: headless UI (no X, GTK or SDL, so no display is needed), no sound backends (only the dummy and file drivers),
# no documentation, no libcurl. The whole tree is built, because VICE does not support building single
# emulator targets: several targets in one parallel make build the shared libraries twice at the same time
# ("mv: cannot stat '.deps/archdep_access.Tpo'"), and x64sc alone does not build liblinenoiseng.a. Only x64sc and
# the tools the tests use (c1541, cartconv, petcat) are installed.
# --without-residfp: VICE makes reSIDfp the default SID engine when it is built in. The tests and the SID statements
# of the knowledge registry are about reSID, so the image has only reSID.
# --disable-arch: VICE's configure otherwise adds -march=native, and the image is cached and reused on CI runners with
# other CPUs, where x64sc then stops with "Illegal instruction".
# The release tarball's data directory includes the C64 and 1541 ROM images that scripts/fetch-vice-roms.mjs checks.
RUN curl -fsSL --retry 5 --retry-delay 10 -o vice.tar.gz "https://sourceforge.net/projects/vice-emu/files/releases/vice-${VICE_VERSION}.tar.gz/download" && \
    echo "${VICE_SHA256}  vice.tar.gz" | sha256sum -c - && \
    tar xzf vice.tar.gz && cd "vice-${VICE_VERSION}" && \
    ./configure --prefix=/usr/local --enable-headlessui --disable-arch --disable-html-docs --disable-pdf-docs \
      --without-pulse --without-alsa --without-oss --without-libcurl --without-residfp && \
    make -j"$(nproc)" && \
    install -m 755 src/x64sc src/c1541 src/tools/cartconv/cartconv src/tools/petcat/petcat /usr/local/bin/ && \
    make -C data install && \
    /usr/local/bin/x64sc -version

# 64tass from the release source (a plain Makefile).
RUN curl -fsSL -o 64tass.zip "https://sourceforge.net/projects/tass64/files/source/64tass-${TASS_VERSION}-src.zip/download" && \
    echo "${TASS_SHA256}  64tass.zip" | sha256sum -c - && \
    unzip -q 64tass.zip && cd "64tass-${TASS_VERSION}-src" && \
    make -j"$(nproc)" && \
    install -m 755 64tass /usr/local/bin/ && \
    /usr/local/bin/64tass --version

FROM ubuntu:24.04

# x64sc, c1541, cartconv, petcat, 64tass and the VICE data directory (/usr/local/share/vice).
COPY --from=tools /usr/local/bin/x64sc /usr/local/bin/c1541 /usr/local/bin/cartconv /usr/local/bin/petcat /usr/local/bin/64tass /usr/local/bin/
COPY --from=tools /usr/local/share/vice /usr/local/share/vice

# Copy dependency list into image
COPY apt-packages.txt /tmp/apt-packages.txt

# Install dependencies
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive xargs -a /tmp/apt-packages.txt apt-get install -y && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# Fails the image build when a shared library of the copied binaries is missing at run time, or when python3 (used by
# the REU image builder test of test/knowledge/gdevToolchain.test.mjs in the knowledge VICE step) is absent.
RUN x64sc -version && 64tass --version && python3 --version

# Install Node.js 24 using n version manager
RUN npm install -g n && \
    n 24 && \
    node -v

# Install Bun (system-wide under /usr/local)
ENV BUN_INSTALL=/usr/local
RUN curl -fsSL https://bun.sh/install | bash -s "bun-v1.3.1"

# Create non-root user for running the application
RUN useradd -m -d /app c64bridge && \
    install -d -o c64bridge -g c64bridge /app/.local/state/vice

# Set working directory
WORKDIR /app

# Copy package files for dependency installation
COPY --chown=c64bridge:c64bridge package.json package-lock.json ./

# Install dependencies
RUN npm ci --only=production

# Copy the rest of the application
COPY --chown=c64bridge:c64bridge . .

# Switch to non-root user
USER c64bridge

# A cycle-limit exit is status 1 with a diagnostic. VICE 3.10 can instead
# exit with a segmentation fault and lose the diagnostic if it cannot log.
RUN status=0; output=$(x64sc -console -default -sounddev dummy -warp -limitcycles 2000000 2>&1) || status=$?; \
    printf '%s\n' "$output"; test "$status" -eq 1 && printf '%s\n' "$output" | grep -F 'cycle limit reached'

# Start the MCP server
CMD ["npm", "start"]
