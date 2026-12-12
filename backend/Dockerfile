# syntax=docker/dockerfile:1

# ---- build ----
FROM golang:1.24-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/streamos-api ./cmd/server \
 && CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/iptv-sync ./cmd/iptv-sync

# ---- runtime ----
FROM alpine:3.22
RUN apk add --no-cache ca-certificates tzdata wget yt-dlp ffmpeg \
 && adduser -D -H -u 65532 streamos
WORKDIR /app
COPY --from=build /out/ /app/
ENV HOST=0.0.0.0 \
    PORT=8080 \
    APP_ENV=production \
    PLAYLISTS_DIR=/app/playlists
USER streamos
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/v1/health >/dev/null || exit 1
ENTRYPOINT ["/app/streamos-api"]
