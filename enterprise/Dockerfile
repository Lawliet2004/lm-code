# LM Code Enterprise server with the admin console.
#   docker build -f enterprise/Dockerfile -t lmcode-enterprise-server:0.1.0 .
# Run it in the root folder of the repository. For a restricted network, pass
# your own mirrors: --build-arg NODE_IMAGE=… RUST_IMAGE=… RUNTIME_IMAGE=…
ARG NODE_IMAGE=node:24-trixie-slim
ARG RUST_IMAGE=rust:1.99-slim-trixie
ARG RUNTIME_IMAGE=debian:trixie-slim

FROM ${NODE_IMAGE} AS console
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json tsconfig.node.json ./
COPY src ./src
COPY enterprise/admin ./enterprise/admin
RUN npm run build:console

FROM ${RUST_IMAGE} AS server
WORKDIR /src
COPY enterprise/Cargo.toml enterprise/Cargo.lock ./
COPY enterprise/crates ./crates
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/src/target \
    cargo build --release --locked -p lmcode-enterprise-server && cp target/release/lmcode-enterprise-server /server

FROM ${RUNTIME_IMAGE}
# git reads Git knowledge sources. The certificates verify outgoing TLS.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin lmcode
COPY --from=server /server /usr/local/bin/lmcode-enterprise-server
COPY --from=console /src/enterprise/admin/dist /usr/share/lmcode-enterprise/console
ENV LMCODE_LISTEN=0.0.0.0:8787 LMCODE_CONSOLE_DIR=/usr/share/lmcode-enterprise/console LMCODE_DATA_DIR=/tmp
USER 10001:10001
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=6s --start-period=20s CMD ["lmcode-enterprise-server", "health"]
ENTRYPOINT ["lmcode-enterprise-server"]
CMD ["serve"]
