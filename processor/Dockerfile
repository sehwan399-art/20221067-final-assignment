# syntax=docker/dockerfile:1
ARG TARGETARCH
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS base
FROM base AS rhwp-amd64
ADD --checksum=sha256:9283dd9ecd3182ddb50eeba9a2f26d2d23b5386e39defb081e52a3706916e65d https://github.com/edwardkim/rhwp/releases/download/v0.9.1/rhwp-v0.9.1-linux-x86_64.tar.gz /tmp/rhwp.tar.gz
FROM base AS rhwp-arm64
ADD --checksum=sha256:85d17b51b96badadafd4a1f890c0d182a44d3100ff1a9f41c9235bf901f4cdd8 https://github.com/edwardkim/rhwp/releases/download/v0.9.1/rhwp-v0.9.1-linux-aarch64.tar.gz /tmp/rhwp.tar.gz
FROM rhwp-${TARGETARCH} AS rhwp
RUN tar -xzf /tmp/rhwp.tar.gz -C /tmp

FROM base
RUN apt-get -o Acquire::Retries=3 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
      python3 python3-olefile python3-pil libreoffice-impress libreoffice-writer libreoffice-calc \
      fonts-liberation fonts-noto-cjk libheif-examples \
    && rm -rf /var/lib/apt/lists/*
COPY --from=rhwp /tmp/rhwp/ /opt/rhwp/
WORKDIR /app
COPY reader.py service.py ./
USER 10001:10001
ENV HOME=/tmp XDG_CACHE_HOME=/tmp PYTHONDONTWRITEBYTECODE=1 RHWP_WEBFONT_OFFLINE=1
ENTRYPOINT ["python3","service.py"]
