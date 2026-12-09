FROM nginx:stable-alpine@sha256:901e593c95dc85f5a729f5765516321366ef4ac401821431d408897e95287d0a
RUN apk add --no-cache python3 ca-certificates \
    && addgroup -S drop && adduser -S -G drop drop
WORKDIR /app
COPY capture.py service.py ./
USER drop
ENV PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["python3","service.py"]
