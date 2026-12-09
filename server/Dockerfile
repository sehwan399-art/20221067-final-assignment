FROM nginx:stable-alpine@sha256:901e593c95dc85f5a729f5765516321366ef4ac401821431d408897e95287d0a
WORKDIR /app
RUN apk add --no-cache nodejs=24.22.3-r0 tesseract-ocr=5.5.2-r0 \
      tesseract-ocr-data-kor=5.5.2-r0 tesseract-ocr-data-eng=5.5.2-r0 \
    && addgroup -S drop \
    && adduser -S -G drop drop \
    && mkdir -p /data/connection \
    && chown -R drop:drop /data \
    && chmod 700 /data/connection
COPY main.mjs plan.mjs provider.mjs http.mjs local-ocr.mjs study.mjs ./
USER drop
ENTRYPOINT ["node", "main.mjs"]
